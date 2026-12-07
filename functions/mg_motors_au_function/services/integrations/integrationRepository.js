'use strict';

/**
 * integrationRepository.js
 * -----------------------------------------------------------------------
 * Reads of a dealer's integration setup: the dealer row, its integration,
 * its field/status mappings and a lead's mapping to that integration.
 * Moved out of crmIntegrationService.js unchanged; it still re-exports
 * these, so existing callers keep working.
 */

const { cachedForRun } = require('./mappingRunCache');
const {
  DEALERS_TABLE, DEALER_INTEGRATIONS_TABLE, FIELD_MAPPINGS_TABLE, STATUS_MAPPINGS_TABLE,
  LEAD_INTEGRATIONS_TABLE, LEADS_TABLE, safeQuoteForZcql,
} = require('./integrationTables');

async function findDealerByCode(catalystApp, dealerCode) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${DEALERS_TABLE} WHERE dealer_code = '${safeQuoteForZcql(dealerCode)}' LIMIT 1`
  );
  return rows.length > 0 ? rows[0][DEALERS_TABLE] : null;
}

async function getIntegrationByDealerCode(catalystApp, dealerCode) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${DEALER_INTEGRATIONS_TABLE} WHERE dealer_code = '${safeQuoteForZcql(dealerCode)}' LIMIT 1`
  );
  return rows.length > 0 ? rows[0][DEALER_INTEGRATIONS_TABLE] : null;
}

/**
 * Every dealer integration, keyed by dealer_code (the first row by ROWID when a
 * code repeats). The table holds one row per onboarded dealer, so a sweep that
 * needs many dealers' integrations reads it once instead of once per dealer:
 * the routing-hold sweep looked up ~124 dealer codes per run, almost all of
 * them dealers with no integration (27 Oct 2026).
 */
async function getIntegrationsByDealerCode(catalystApp) {
  const byCode = new Map();
  const PAGE = 300; // ZCQL's row cap per query
  for (let offset = 0; ; offset += PAGE) {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${DEALER_INTEGRATIONS_TABLE} ORDER BY ROWID ASC LIMIT ${offset + 1}, ${PAGE}`
    );
    for (const row of rows) {
      const integration = row[DEALER_INTEGRATIONS_TABLE];
      if (integration && !byCode.has(integration.dealer_code)) byCode.set(integration.dealer_code, integration);
    }
    if (rows.length < PAGE) return byCode;
  }
}

// Read once per dealer per sweep when MAPPING_CACHE_PER_RUN is on (Batch 9a).
async function getFieldMappings(catalystApp, integrationId) {
  return cachedForRun('field', integrationId, async () => {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${FIELD_MAPPINGS_TABLE} WHERE integration_id = ${integrationId}`
    );
    return rows.map((r) => r[FIELD_MAPPINGS_TABLE]);
  });
}

/**
 * Looks a lead_integrations row up scoped to BOTH the lead and the
 * integration. zoho_lead_id is not unique on that table, so the previous
 * unscoped `WHERE zoho_lead_id = ...  LIMIT 1` could hand back a
 * different dealer's mapping for the same MG lead.
 */
async function findLeadMappingForIntegration(catalystApp, integration, zohoLeadId) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE zoho_lead_id = '${safeQuoteForZcql(zohoLeadId)}' AND integration_id = ${integration.ROWID} LIMIT 1`
  );
  return rows.length > 0 ? rows[0][LEAD_INTEGRATIONS_TABLE] : null;
}

async function getStatusMappings(catalystApp, integrationId) {
  return cachedForRun('status', integrationId, async () => {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${STATUS_MAPPINGS_TABLE} WHERE integration_id = ${integrationId}`
    );
    return rows.map((r) => r[STATUS_MAPPINGS_TABLE]);
  });
}

/** True when any lead is mapped to this integration (its CRM account cannot then change silently). */
async function hasLinkedLeads(catalystApp, integrationId) {
  const linked = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integrationId} LIMIT 1`
  );
  return linked.length > 0;
}

/** The dealer's local lead row for an MG lead id, or null. */
async function findDealerLead(catalystApp, dealerCode, crmRecordId) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(crmRecordId)}' AND dealer_code = '${safeQuoteForZcql(dealerCode)}' LIMIT 1`
  );
  return rows.length > 0 ? rows[0][LEADS_TABLE] : null;
}

module.exports = {
  hasLinkedLeads,
  findDealerLead,
  findDealerByCode,
  getIntegrationByDealerCode,
  getIntegrationsByDealerCode,
  getFieldMappings,
  findLeadMappingForIntegration,
  getStatusMappings,
};
