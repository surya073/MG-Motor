'use strict';

/**
 * pendingLostBackfillService.js
 * -----------------------------------------------------------------------
 * One-off, idempotent backfill: Fusion "pendingLost" is Lost for every Fusion
 * dealer (MG, 30 Nov 2026; fusionSdInbound.js). Before that, each pendingLost
 * webhook was held as STATUS_MAPPING_NOT_FOUND (Unhappy 4). Fusion cannot be read
 * back and its webhook bodies were not stored (INBOUND_EVENT_STORE off), so the
 * replay sweep can never apply them. This applies them now.
 *
 * Candidates are the open (FAILED) held log rows whose message names pendingLost,
 * grouped by dealer record. A lead is written only when it still belongs to that
 * dealer and MG still has it waiting (Not Contacted / Update Pending / blank), in
 * the mirror AND in the live OEM record, and the two agree. The write goes through
 * the Fusion inbound path (crmIntegrationService.processResolvedInboundLead) with
 * the status Fusion sent, so it gets the same Lost handling as a live webhook (Lost
 * Lead, Enquiry Outcome Lost), the same checks (consent, routing, removed leads),
 * the mirror update, the timeline entry and the echo suppression towards Fusion.
 * The dealer's lost reason was in the unstored body, so none is written.
 *
 * The held rows of a written lead are closed as RECOVERED; those of a lead MG has
 * already moved on (Lost, Contacted, reassigned, ...) as EXPIRED, so the replay
 * queue stops carrying them. A dry run writes nothing.
 */

const crypto = require('crypto');
const oemCrmService = require('../zohoCrmService');
const logger = require('../../utils/logger');
const pathPolicy = require('./pathPolicyService');
const crmIntegrationService = require('./crmIntegrationService');
const { translateFusionWebhook } = require('./adapters/fusionSdInbound');

const LOGS_TABLE = 'integration_logs';
const INTEGRATIONS_TABLE = 'dealer_integrations';
const LEADS_TABLE = 'leads';
const PAGE = 300;
const MAX_PAGES = 10;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const FUSION_STATUS = 'pendingLost';

const quote = (value) => String(value).replace(/'/g, "''");
const unwrap = (rows, table) => (rows || []).map((row) => row[table] || row);
const isWaiting = (status) => {
  const value = String(status ?? '').trim();
  return value === '' || value === '-None-' || pathPolicy.isWaitingForDealerActionStatus(value);
};

async function heldRows(catalystApp) {
  const out = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = unwrap(await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, integration_id, dealer_code, zoho_lead_id, external_lead_id, error_message, CREATEDTIME FROM ${LOGS_TABLE} `
      + `WHERE status = 'FAILED' AND error_message LIKE '*${FUSION_STATUS}*' ORDER BY ROWID ASC LIMIT ${page * PAGE + 1}, ${PAGE}`
    ), LOGS_TABLE);
    out.push(...rows.filter((row) => String(row.error_message || '').startsWith('STATUS_MAPPING_NOT_FOUND')));
    if (rows.length < PAGE) break;
  }
  return out;
}

async function closeRows(catalystApp, rows, status) {
  for (const row of rows) {
    await catalystApp.datastore().table(LOGS_TABLE).updateRow({ ROWID: row.ROWID, status });
  }
}

/**
 * @param {object} catalystApp
 * @param {object} [options]
 * @param {boolean} [options.dryRun=false] report what would change, write nothing
 * @param {number} [options.limit=50] most leads written in one call (re-run for the rest)
 * @param {object} [options.crmService] OEM CRM service (tests)
 */
async function backfillFusionPendingLost(catalystApp, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const limit = Math.min(Math.max(Number(options.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const crmService = options.crmService || oemCrmService;
  const result = { dryRun, candidates: 0, updated: [], skipped: [], failed: [], remaining: 0, closedRows: 0 };

  const integrations = new Map(unwrap(await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${INTEGRATIONS_TABLE} WHERE crm_type = 'FUSION_SD'`
  ), INTEGRATIONS_TABLE).map((row) => [String(row.ROWID), row]));

  // One entry per dealer record (integration + Fusion lead id).
  const groups = new Map();
  for (const row of await heldRows(catalystApp)) {
    const integration = integrations.get(String(row.integration_id));
    if (!integration || !row.zoho_lead_id || !row.external_lead_id) continue;
    const key = `${integration.ROWID}:${row.external_lead_id}`;
    if (!groups.has(key)) groups.set(key, { integration, zohoLeadId: String(row.zoho_lead_id), externalId: String(row.external_lead_id), rows: [] });
    groups.get(key).rows.push(row);
  }
  result.candidates = groups.size;

  const mappingsByIntegration = new Map();
  for (const group of groups.values()) {
    const { integration, zohoLeadId, externalId, rows } = group;
    const entry = { zohoLeadId, dealerCode: integration.dealer_code, heldEvents: rows.length };
    if (result.updated.length + result.failed.length >= limit) { result.remaining += 1; continue; }
    try {
      const [mirror] = unwrap(await catalystApp.zcql().executeZCQLQuery(
        `SELECT crm_record_id, dealer_code, lead_status FROM ${LEADS_TABLE} WHERE crm_record_id = '${quote(zohoLeadId)}' LIMIT 1`
      ), LEADS_TABLE);
      let reason = null;
      let liveStatus = null;
      if (!mirror) reason = 'NOT_IN_MIRROR';
      else if (String(mirror.dealer_code) !== String(integration.dealer_code)) reason = 'LEAD_REASSIGNED';
      else if (!isWaiting(mirror.lead_status)) reason = 'MG_STATUS_ALREADY_PROGRESSED';
      else {
        const [live] = await crmService.fetchOemLeadsByIds([zohoLeadId]);
        liveStatus = live?.Lead_Status ?? null;
        if (!live) reason = 'NOT_IN_OEM_CRM';
        else if (!isWaiting(liveStatus)) reason = 'MG_STATUS_ALREADY_PROGRESSED';
        else if (String(liveStatus ?? '') !== String(mirror.lead_status ?? '')) reason = 'MIRROR_OUT_OF_DATE';
      }
      const from = liveStatus ?? mirror?.lead_status ?? null;

      if (reason) {
        result.skipped.push({ ...entry, from, reason });
        // Nothing left to apply: retire the held rows (never for a lagging mirror,
        // which a later run should look at again).
        if (!dryRun && reason !== 'MIRROR_OUT_OF_DATE' && reason !== 'NOT_IN_OEM_CRM') {
          await closeRows(catalystApp, rows, 'EXPIRED');
          result.closedRows += rows.length;
        }
        continue;
      }
      if (dryRun) { result.updated.push({ ...entry, from, to: 'Lost Lead' }); continue; }

      if (!mappingsByIntegration.has(integration.ROWID)) {
        mappingsByIntegration.set(integration.ROWID, {
          field: await crmIntegrationService.getFieldMappings(catalystApp, integration.ROWID),
          status: await crmIntegrationService.getStatusMappings(catalystApp, integration.ROWID),
        });
      }
      const mappings = mappingsByIntegration.get(integration.ROWID);
      const { record } = translateFusionWebhook({ lead_id: externalId, enquiryStatus: FUSION_STATUS }, mappings.field);
      const outcome = await crmIntegrationService.processResolvedInboundLead(
        catalystApp, integration, externalId, record,
        mappings.field, mappings.status, crypto.randomUUID(), crmService
      );
      if (outcome?.skipped || outcome?.held || outcome?.terminal) {
        result.skipped.push({ ...entry, from, reason: outcome.reason || 'NOT_APPLIED' });
        continue;
      }
      await closeRows(catalystApp, rows, 'RECOVERED');
      result.closedRows += rows.length;
      result.updated.push({ ...entry, from, to: 'Lost Lead' });
    } catch (err) {
      logger.error('pendingLostBackfillService', `pendingLost backfill failed for lead ${zohoLeadId}`, err);
      result.failed.push({ ...entry, error: err.code || err.message });
    }
  }
  return result;
}

module.exports = { backfillFusionPendingLost };
