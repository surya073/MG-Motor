'use strict';

/**
 * notQualifiedOutcomeBackfillService.js
 * -----------------------------------------------------------------------
 * One-off, idempotent backfill (MG weekly meeting, 15 Dec 2026): a lead MG
 * holds as "Not Qualified" is closed, so its Enquiry_Outcome becomes "Lost"
 * (not Outcome Pending) and its Closed Date (Sold_Date) is the day the status
 * became Not Qualified, as a dealer's Not Qualified now sets going forward.
 *
 * Candidates come from the local mirror (duplicates, which MG itself marks Not
 * Qualified, are left out), but each one is re-read from the OEM CRM first:
 * only a lead still Not Qualified there is written, and only the fields still
 * missing. An order or closed outcome is never replaced; an existing Closed
 * Date is never replaced. The Closed Date is the day (Australian time) of MG's
 * Last_Status_Changed, which is the Not Qualified change while the status
 * still is Not Qualified. Writes only Enquiry_Outcome / Sold_Date to the OEM
 * CRM and mirrors the outcome on leads.enquiry_outcome; it never pushes to a
 * dealer or changes a status.
 *
 * Paged by ROWID: call it repeatedly, passing back `nextAfterRowId`, until
 * `done` is true.
 */

const oemCrmService = require('../zohoCrmService');
const logger = require('../../utils/logger');
const pathPolicy = require('./pathPolicyService');
const { mgToday } = require('./oemLeadWriteBack');

const LEADS_TABLE = 'leads';
const NOT_QUALIFIED = 'Not Qualified';
const LOST_OUTCOME = 'Lost';
// Outcomes that are still open, so Lost may replace them (as on the live path).
const OPEN_OUTCOMES = new Set(['', '-none-', '(required)', 'outcome pending', 'no outcome', 'test drive']);
const MAX_LIMIT = 50;

const norm = (value) => String(value ?? '').trim().toLowerCase();
const quote = (value) => String(value).replace(/'/g, "''");

function toRowId(value) {
  const text = String(value ?? '0').trim();
  return /^\d+$/.test(text) ? text : '0';
}

async function listNotQualifiedLeads(catalystApp, { afterRowId, limit, dealerCodes }) {
  const where = [
    `ROWID > ${afterRowId}`,
    `lead_status = '${NOT_QUALIFIED}'`,
    "(sync_status IS NULL OR sync_status != 'DUPLICATE_LINKED')",
  ];
  if (dealerCodes.length > 0) {
    where.push(`dealer_code IN (${dealerCodes.map((code) => `'${quote(code)}'`).join(',')})`);
  }
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID, crm_record_id, dealer_code, lead_status, enquiry_outcome FROM ${LEADS_TABLE} `
    + `WHERE ${where.join(' AND ')} ORDER BY ROWID ASC LIMIT 0, ${limit}`
  );
  return (rows || []).map((row) => row[LEADS_TABLE] || row);
}

// The day the lead became Not Qualified: MG's Last_Status_Changed, in Australian time.
function notQualifiedDay(record) {
  const at = pathPolicy.parseTimestamp(record.Last_Status_Changed);
  return at ? mgToday(at) : null;
}

/** The OEM fields still missing on a lead MG holds as Not Qualified. */
function missingClosingFields(record) {
  const fields = {};
  if (OPEN_OUTCOMES.has(norm(record.Enquiry_Outcome))) fields.Enquiry_Outcome = LOST_OUTCOME;
  if (!record.Sold_Date) {
    const day = notQualifiedDay(record);
    if (day) fields.Sold_Date = day;
  }
  return fields;
}

/**
 * @param {object} catalystApp
 * @param {object} [options]
 * @param {string|number} [options.afterRowId='0']  resume after this leads ROWID
 * @param {number} [options.limit=20]               leads per call (max 50)
 * @param {string[]} [options.dealerCodes=[]]       limit to these dealers; empty = all
 * @param {boolean} [options.dryRun=false]          report what would be written, write nothing
 * @param {number} [options.deadline]               epoch ms; stop starting new writes after it
 */
async function backfillNotQualifiedOutcome(catalystApp, options = {}) {
  const afterRowId = toRowId(options.afterRowId);
  const limit = Math.min(Math.max(parseInt(options.limit, 10) || 20, 1), MAX_LIMIT);
  const dealerCodes = (Array.isArray(options.dealerCodes) ? options.dealerCodes : [])
    .map((code) => String(code).trim()).filter(Boolean);
  const dryRun = Boolean(options.dryRun);
  const deadline = Number.isFinite(options.deadline) ? options.deadline : Infinity;

  const leads = await listNotQualifiedLeads(catalystApp, { afterRowId, limit, dealerCodes });
  const result = {
    dryRun, scanned: 0, nextAfterRowId: afterRowId, done: false,
    updated: [], skipped: [], failed: [],
  };

  const withRecord = leads.filter((lead) => lead.crm_record_id);
  const live = new Map();
  if (withRecord.length > 0) {
    const records = await oemCrmService.fetchOemLeadsByIds(withRecord.map((lead) => lead.crm_record_id));
    (records || []).forEach((record) => live.set(String(record.id), record));
  }

  for (const lead of leads) {
    if (Date.now() > deadline) break; // resume from nextAfterRowId on the next call
    result.scanned += 1;
    result.nextAfterRowId = String(lead.ROWID);
    const ref = { crmRecordId: String(lead.crm_record_id || ''), dealerCode: String(lead.dealer_code || '') };
    // The OEM CRM is the truth: the mirror can lag behind an MG user's edit.
    const record = live.get(ref.crmRecordId);
    if (!record) { result.skipped.push({ ...ref, reason: 'NOT_IN_OEM_CRM' }); continue; }
    if (norm(record.Lead_Status) !== norm(NOT_QUALIFIED)) {
      result.skipped.push({ ...ref, reason: 'NOT_NOT_QUALIFIED_IN_OEM_CRM', status: record.Lead_Status ?? null });
      continue;
    }
    const fields = missingClosingFields(record);
    if (Object.keys(fields).length === 0) {
      result.skipped.push({ ...ref, reason: 'ALREADY_CLOSED', outcome: record.Enquiry_Outcome ?? null, closedDate: record.Sold_Date ?? null });
      continue;
    }
    const entry = { ...ref, fromOutcome: record.Enquiry_Outcome ?? null, fields };
    if (dryRun) { result.updated.push(entry); continue; }
    try {
      await oemCrmService.updateOemLead(ref.crmRecordId, fields);
      result.updated.push(entry);
    } catch (err) {
      result.failed.push({ ...ref, error: String(err.message || err).slice(0, 200) });
      logger.error('notQualifiedOutcomeBackfillService', `Could not close Not Qualified lead ${ref.crmRecordId}`, err);
      continue;
    }
    if (fields.Enquiry_Outcome) {
      try {
        await catalystApp.datastore().table(LEADS_TABLE).updateRow({ ROWID: lead.ROWID, enquiry_outcome: LOST_OUTCOME });
      } catch (err) {
        // The OEM CRM is written; the next lead sync refreshes the mirror.
        logger.error('notQualifiedOutcomeBackfillService', `OEM lead ${ref.crmRecordId} updated but its mirror row ${lead.ROWID} was not`, err);
      }
    }
  }

  result.done = leads.length < limit && result.scanned === leads.length;
  return result;
}

module.exports = { backfillNotQualifiedOutcome, missingClosingFields, MAX_LIMIT };
