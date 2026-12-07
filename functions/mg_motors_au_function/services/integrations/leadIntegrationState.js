'use strict';

/**
 * leadIntegrationState.js
 * -----------------------------------------------------------------------
 * Shared state helpers used by both sync directions (outbound MG -> dealer in
 * crmIntegrationService.js, inbound dealer -> MG in inboundLeadSyncService.js):
 * consent checks and the consent hold (Unhappy 8), held / retired lead
 * mappings, the dealer action clock, and whether an integration is still
 * usable. Moved unchanged.
 */

const { CONSENT_MISMATCH_ERROR_CODE, writeLog } = require('./integrationLogService');
const { DEALER_INTEGRATIONS_TABLE, LEADS_TABLE, LEAD_INTEGRATIONS_TABLE } = require('./integrationTables');
const { findLeadMappingForIntegration } = require('./integrationRepository');
const { isEnabled } = require('./dealerPushPolicy');
const { isSlaDealerActionClockEnabled } = require('../../config/env');
const logger = require('../../utils/logger');
const pathPolicy = require('./pathPolicyService');
const { toCatalystDateTime } = require('../../utils/dateFormat');

function resolveConsentValue(rawValue) {
  return pathPolicy.resolveBoolean(rawValue);
}

function extractAffectedFieldNames(externalPayload, externalLeadId) {
  const raw = externalPayload.affected_fields;
  // Zoho legitimately sends [] for inserts and can omit change detail on
  // channels registered without return_affected_field_values. Treat an empty
  // list as "unknown/full record", not "zero fields changed"; the latter made
  // a fetched record produce FIELD_MAPPING_INVALID and dropped real updates.
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const flattened = [];
  raw.forEach((entry) => {
    if (typeof entry === 'string') {
      flattened.push(entry);
    } else if (entry && typeof entry === 'object') {
      Object.entries(entry).forEach(([id, fields]) => {
        if (Array.isArray(fields) && (!externalLeadId || id === externalLeadId)) {
          flattened.push(...fields);
        }
      });
    }
  });
  return flattened.length > 0 ? flattened : null;
}

/**
 * Parks a lead_integrations row in a HELD state so the
 * inbound event is neither lost nor applied. Released once MG approves
 * the mapping and the dealer's next update arrives, or via a replay.
 */
async function markMappingHeld(catalystApp, mappingRowId, reason) {
  try {
    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mappingRowId,
      sync_status: 'HELD',
      last_attempted_at: toCatalystDateTime(),
      last_error: String(reason).slice(0, 500),
    });
  } catch (err) {
    logger.error('crmIntegrationService', `Failed to mark mapping ${mappingRowId} HELD`, err);
  }
}

async function handleConsentMismatch(catalystApp, integration, leadRow, zohoLeadId, requestReference, side, consentValue) {
  const reasonDetail =
    consentValue === null
      ? 'accept_privacy_policy is missing'
      : consentValue === false
      ? 'accept_privacy_policy is false — sharing not permitted'
      : `accept_privacy_policy value "${leadRow?.accept_privacy_policy}" could not be safely translated to a boolean`;

  logger.error(
    'crmIntegrationService',
    `Consent/privacy mismatch for lead ${zohoLeadId} (dealer ${integration.dealer_code}, ${side}) — ${reasonDetail}. Enquiry held.`
  );

  if (leadRow?.ROWID) {
    try {
      await catalystApp.datastore().table(LEADS_TABLE).updateRow({
        ROWID: leadRow.ROWID,
        sync_status: 'CONSENT_HOLD',
      });
    } catch (err) {
      logger.error('crmIntegrationService', `Failed to set consent hold for lead ${zohoLeadId}`, err);
    }
  }

  let wasAlreadyHeld = false;
  try {
    const mappingTable = catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE);
    const existingMapping = await findLeadMappingForIntegration(catalystApp, integration, zohoLeadId);
    wasAlreadyHeld = existingMapping?.sync_status === 'CONSENT_HOLD';

    if (existingMapping) {
      await mappingTable.updateRow({
        ROWID: existingMapping.ROWID,
        sync_status: 'CONSENT_HOLD',
        last_attempted_at: toCatalystDateTime(),
        last_error: CONSENT_MISMATCH_ERROR_CODE,
      });
    } else {
      await mappingTable.insertRow({
        dealer_code: integration.dealer_code,
        zoho_lead_id: zohoLeadId,
        integration_id: integration.ROWID,
        sync_status: 'CONSENT_HOLD',
        last_attempted_at: toCatalystDateTime(),
        last_error: CONSENT_MISMATCH_ERROR_CODE,
      });
    }
  } catch (err) {
    logger.error('crmIntegrationService', `Failed to record CONSENT_HOLD mapping for lead ${zohoLeadId}`, err);
  }

  await writeLog(catalystApp, {
    integration_id: integration.ROWID,
    dealer_code: integration.dealer_code,
    direction: side === 'OUTBOUND' ? 'ZOHO_TO_EXTERNAL_CRM' : 'EXTERNAL_CRM_TO_ZOHO',
    operation: side === 'OUTBOUND' ? 'CREATE_LEAD' : 'UPDATE_LEAD',
    zoho_lead_id: zohoLeadId,
    status: 'FAILED',
    error_message: CONSENT_MISMATCH_ERROR_CODE,
    request_reference: requestReference,
  }, { scenarioCode: 'Unhappy 8', notify: !wasAlreadyHeld, leadRow, reason: reasonDetail });

  return { skipped: true, reason: 'CONSENT_HOLD', held: true, scenarioCode: 'Unhappy 8' };
}

/**
 * ============================================================
 * OUTBOUND: our `leads` row -> External CRM
 * ============================================================
 * Called from leadSyncService.js's syncLeads() loop — see the exact
 * patch to that file below. `leadRow` is the mappedRow (+ crm_record_id
 * and ROWID) already produced by mapCrmRecordToLeadRow there — we do
 * NOT re-fetch or re-shape anything here.
 */

// Reject obsolete work without changing the current owner's lead state or badge.
async function retireObsoleteMapping(catalystApp, integration, leadId, reason) {
  const mapping = await findLeadMappingForIntegration(catalystApp, integration, leadId);
  if (mapping && (mapping.sync_status !== 'HELD' || mapping.last_error !== reason)) {
    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mapping.ROWID, sync_status: 'HELD', last_error: reason,
      last_attempted_at: toCatalystDateTime(), next_retry_at: null,
    });
  }
  return { skipped: true, held: true, reason,
    terminal: reason === 'LEAD_REMOVED' || reason === 'DEALER_ROUTING_INVALID' };
}

async function readCurrentIntegration(catalystApp, integration) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${DEALER_INTEGRATIONS_TABLE} WHERE ROWID = ${integration.ROWID} LIMIT 1`
  );
  return rows[0]?.[DEALER_INTEGRATIONS_TABLE] || null;
}

function integrationUnavailable(integration, direction) {
  return !integration || integration.integration_type !== 'EXTERNAL_CRM'
    || ['NOT_CONFIGURED', 'CONFIGURING', 'DISABLED'].includes(integration.status)
    || !isEnabled(integration[`${direction}_enabled`]);
}

/**
 * SLA_DEALER_ACTION_CLOCK (Batch 7): restarts the dealer's SLA clock. Written
 * on its own and never fails the caller, so switching the flag on before the
 * lead_integrations.last_dealer_action_at column exists breaks nothing.
 */
async function stampDealerActionClock(catalystApp, mappingRowId, at) {
  if (!isSlaDealerActionClockEnabled() || !mappingRowId) return;
  try {
    let stampAt = at || new Date();
    // A dealer action dated by its event (OEM review 4.2) may be older than the
    // clock already holds; the clock only ever moves forward.
    if (at) {
      const rows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE ROWID = ${Number(mappingRowId)} LIMIT 1`
      );
      const current = pathPolicy.parseTimestamp(rows[0]?.[LEAD_INTEGRATIONS_TABLE]?.last_dealer_action_at);
      if (current && current >= stampAt) return;
    }
    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mappingRowId,
      last_dealer_action_at: toCatalystDateTime(stampAt),
    });
  } catch (err) {
    logger.error(
      'crmIntegrationService',
      `Could not record the dealer-action time on mapping ${mappingRowId} (does lead_integrations.last_dealer_action_at exist?)`,
      err
    );
  }
}

module.exports = {
  resolveConsentValue,
  extractAffectedFieldNames,
  markMappingHeld,
  handleConsentMismatch,
  retireObsoleteMapping,
  readCurrentIntegration,
  integrationUnavailable,
  stampDealerActionClock,
};
