'use strict';

/**
 * pendingOutcomeBackfillService.js
 * -----------------------------------------------------------------------
 * One-off, idempotent backfill (MG, 1 Dec 2026): a lead already delivered to
 * its dealer with no Enquiry Outcome gets "Outcome Pending" (stored value
 * "No Outcome"), as delivery now sets it (deliveryAcknowledgementFields).
 *
 * MG's record is re-read live before each write, so an outcome set since the
 * local mirror was last synced is never replaced. It writes only Enquiry_Outcome,
 * mirrors it on the local leads row (so MG's next sync of the write is not a
 * change and nothing is sent to the dealer), and never pushes anything to a
 * dealer or changes a lead status. Running it twice writes nothing new.
 *
 * Paged by ROWID so a run stays inside one function invocation: call it
 * repeatedly, passing back `nextAfterRowId`, until `done` is true.
 */

const oemCrmService = require('../zohoCrmService');
const logger = require('../../utils/logger');
const { PENDING_ENQUIRY_OUTCOME, isEmptyEnquiryOutcome } = require('./crmIntegrationService');

const LEADS_TABLE = 'leads';
const MAX_LIMIT = 50;

function quote(value) {
  return String(value).replace(/'/g, "''");
}

function toRowId(value) {
  const text = String(value ?? '0').trim();
  return /^\d+$/.test(text) ? text : '0';
}

/** The delivered leads after `afterRowId`, oldest first. */
async function listDeliveredLeads(catalystApp, { afterRowId, limit, dealerCodes }) {
  const where = [
    `ROWID > ${afterRowId}`,
    'dealer_crm_record_id IS NOT NULL',
    "dealer_crm_record_id != ''",
  ];
  if (dealerCodes.length > 0) {
    where.push(`dealer_code IN (${dealerCodes.map((code) => `'${quote(code)}'`).join(',')})`);
  }
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID, crm_record_id, dealer_code, enquiry_outcome FROM ${LEADS_TABLE} `
    + `WHERE ${where.join(' AND ')} ORDER BY ROWID ASC LIMIT 0, ${limit}`
  );
  return (rows || []).map((row) => row[LEADS_TABLE] || row);
}

/**
 * @param {object} catalystApp
 * @param {object} [options]
 * @param {string|number} [options.afterRowId='0']  resume after this leads ROWID
 * @param {number} [options.limit=20]               leads per call (max 50)
 * @param {string[]} [options.dealerCodes=[]]       limit to these dealers; empty = all
 * @param {boolean} [options.dryRun=false]          report what would be written, write nothing
 * @param {number} [options.deadline]               epoch ms; stop starting new writes after it
 * @returns {Promise<{scanned:number, updated:number, alreadySet:number, notInMg:number,
 *   failed:number, dryRun:boolean, nextAfterRowId:string, done:boolean, failures:Array}>}
 */
async function backfillPendingOutcome(catalystApp, options = {}) {
  const afterRowId = toRowId(options.afterRowId);
  const limit = Math.min(Math.max(parseInt(options.limit, 10) || 20, 1), MAX_LIMIT);
  const dealerCodes = (Array.isArray(options.dealerCodes) ? options.dealerCodes : [])
    .map((code) => String(code).trim()).filter(Boolean);
  const dryRun = Boolean(options.dryRun);
  const deadline = Number.isFinite(options.deadline) ? options.deadline : Infinity;

  const leads = await listDeliveredLeads(catalystApp, { afterRowId, limit, dealerCodes });
  const result = {
    scanned: 0, updated: 0, alreadySet: 0, notInMg: 0, failed: 0,
    dryRun, nextAfterRowId: afterRowId, done: false, failures: [],
  };

  // One MG read for the page: only leads whose local copy has no outcome.
  const candidates = leads.filter((lead) => lead.crm_record_id && isEmptyEnquiryOutcome(lead.enquiry_outcome));
  const live = new Map();
  if (candidates.length > 0) {
    const records = await oemCrmService.fetchOemLeadsByIds(candidates.map((lead) => lead.crm_record_id));
    (records || []).forEach((record) => live.set(String(record.id), record));
  }

  for (const lead of leads) {
    if (Date.now() > deadline) break; // resume from nextAfterRowId on the next call
    result.scanned += 1;
    result.nextAfterRowId = String(lead.ROWID);
    if (!lead.crm_record_id || !isEmptyEnquiryOutcome(lead.enquiry_outcome)) {
      result.alreadySet += 1;
      continue;
    }
    const record = live.get(String(lead.crm_record_id));
    if (!record) {
      // Deleted in MG, or before LEAD_SYNC_SINCE: nothing to write.
      result.notInMg += 1;
      continue;
    }
    if (!isEmptyEnquiryOutcome(record.Enquiry_Outcome)) {
      result.alreadySet += 1;
      continue;
    }
    if (dryRun) { result.updated += 1; continue; }
    try {
      await oemCrmService.updateOemLead(lead.crm_record_id, { Enquiry_Outcome: PENDING_ENQUIRY_OUTCOME });
      await catalystApp.datastore().table(LEADS_TABLE).updateRow({ ROWID: lead.ROWID, enquiry_outcome: PENDING_ENQUIRY_OUTCOME });
      result.updated += 1;
    } catch (err) {
      result.failed += 1;
      result.failures.push({ rowId: String(lead.ROWID), crmRecordId: lead.crm_record_id, error: String(err.message || err).slice(0, 200) });
      logger.error('pendingOutcomeBackfillService', `Could not set Outcome Pending on lead ${lead.crm_record_id}`, err);
    }
  }

  // Finished when this call saw fewer leads than asked for and none were left unprocessed.
  result.done = leads.length < limit && result.scanned === leads.length;
  return result;
}

module.exports = { backfillPendingOutcome, MAX_LIMIT };
