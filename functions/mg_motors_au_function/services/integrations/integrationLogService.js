'use strict';

/**
 * integrationLogService.js
 * -----------------------------------------------------------------------
 * Writes integration_logs rows and classifies each one into its Happy /
 * Unhappy scenario (classifyLogScenario), and records a scenario event with
 * its alert (recordScenario). Moved out of crmIntegrationService.js
 * unchanged; it still re-exports recordScenario.
 */

const crypto = require('crypto');
const { INTEGRATION_LOGS_TABLE, LEADS_TABLE, safeQuoteForZcql } = require('./integrationTables');
const integrationAlertService = require('./integrationAlertService');
const logger = require('../../utils/logger');
const pathPolicy = require('./pathPolicyService');

const CONSENT_MISMATCH_ERROR_CODE = 'CONSENT_MISMATCH';

const UNHAPPY_3_MESSAGE =
  'The dealer integration failure has remained unresolved for more than 24 hours. The affected enquiry has been routed for critical escalation and manual follow-up.';

const INVALID_DATA_ERROR_CODES = new Set(['FIELD_MAPPING_INVALID', 'LEAD_VALIDATION_FAILED']);

/**
 * Classifies a log entry into the happy/unhappy path taxonomy, so it's
 * persisted at write time instead of re-derived on every read.
 *
 * classificationHint.isStatusSync distinguishes Happy 2 (dealer status
 * change) from Happy 5 (other dealer-side field change) on inbound
 * success — both used to log identically as UPDATE_LEAD with no way to
 * tell them apart afterward.
 *
 * classificationHint.escalateToUnhappy3 is set by syncLeadToExternalCrm
 * once a ZOHO_TO_EXTERNAL_CRM failure (Unhappy 1) has been unresolved
 * for 24h+ (see recordOutboundFailureAndCheckEscalation) — it takes
 * priority over the plain Unhappy 1 fallback below, but nothing else
 * about Unhappy 1's own classification changes.
 *
 * NOTE: this now checks error_message codes even on the
 * EXTERNAL_CRM_TO_ZOHO direction. Previously that direction only ever
 * reached writeLog via the OEM-write-back catch block, so "any failure
 * here = Unhappy 4" was a safe shortcut. Now that the early
 * LEAD_MAPPING_NOT_FOUND / FIELD_MAPPING_INVALID / STATUS_MAPPING_NOT_FOUND
 * throws in processInboundWebhook are also logged (see that function),
 * that shortcut would misclassify them, so those exact codes are
 * checked first.
 */
function classifyLogScenario(
  { direction, operation, status, error_message },
  {
    isStatusSync,
    leadStatusValue,
    escalateToUnhappy3,
    rawDealerStatus,
    unmappedStatusValue,
    scenarioCode,
    scenarioMessage,
  } = {}
) {
  if (operation === 'TEST_CONNECTION') {
    return status === 'SUCCESS'
      ? { name: 'Connection Test', message: 'Connection test succeeded.' }
      : { name: 'Connection Test Failed', message: 'Connection test failed.' };
  }

  // Call sites that know the business outcome (recovery, consent hold,
  // ownership conflict, SLA breach, etc.) are authoritative. This keeps
  // transport details from overwriting an already-established scenario.
  if (scenarioCode) {
    return pathPolicy.scenario(
      scenarioCode,
      scenarioMessage ? { message: scenarioMessage } : {}
    );
  }

  // Recorded but not applied at the dealer (e.g. dealer updates switched
  // off). It neither completes nor fails a register path, so it carries a
  // message but no path name.
  if (status === 'SKIPPED') {
    return { message: scenarioMessage || 'Not applied at the dealer' };
  }

  if (status === 'SUCCESS') {
    if (direction === 'EXTERNAL_CRM_TO_ZOHO') {
      if (isStatusSync) {
        // Always classify the dealer's raw value first. "Lost", "Dropped"
        // and "Not Qualified" are valid Happy 2 outcomes; only the exact
        // spam/junk family is Unhappy 9.
        const statusScenario = pathPolicy.classifyDealerStatus(rawDealerStatus || leadStatusValue);
        if (statusScenario?.code === 'Unhappy 9') {
          return {
            ...statusScenario,
            message: `Dealer rejects enquiry — classified "${rawDealerStatus || leadStatusValue}"; MG status set to Not Qualified`,
          };
        }
        return pathPolicy.scenario('Happy 2');
      }
      return pathPolicy.scenario('Happy 5');
    }
    return pathPolicy.scenario('Happy 1');
  }

  // status === 'FAILED' from here down.
  const code = (error_message || '').trim();

  // The requested 15-path register assigns a failed dealer -> MG status
  // update (including an unmapped raw status held for review) to Unhappy 4.
  // An MG status with no dealer mapping on the way OUT is a dealer mapping
  // problem instead: Unhappy 5, as syncLeadToExternalCrm classifies it.
  if (unmappedStatusValue || code.startsWith('STATUS_MAPPING_NOT_FOUND')) {
    if (!unmappedStatusValue && direction === 'ZOHO_TO_EXTERNAL_CRM') {
      return pathPolicy.scenario('Unhappy 5');
    }
    return pathPolicy.scenario('Unhappy 4', {
      message: `Unmapped or invalid dealer status "${unmappedStatusValue || 'unknown'}" — held for mapping correction`,
    });
  }

  if (code === CONSENT_MISMATCH_ERROR_CODE) {
    return pathPolicy.scenario('Unhappy 8');
  }

  if (code === 'LEAD_MAPPING_NOT_FOUND') {
    return pathPolicy.scenario('Unhappy 7');
  }

  if (INVALID_DATA_ERROR_CODES.has(code)) {
    return pathPolicy.scenario('Unhappy 2');
  }

  if (direction === 'EXTERNAL_CRM_TO_ZOHO') {
    // Everything else on this direction is the OEM write-back call
    // itself failing (ZOHO_UPDATE_FAILED) — genuinely Unhappy 4.
    return pathPolicy.scenario('Unhappy 4');
  }

  // ZOHO_TO_EXTERNAL_CRM, anything else — connectivity/API failure.
  if (escalateToUnhappy3) {
    return pathPolicy.scenario('Unhappy 3', { message: UNHAPPY_3_MESSAGE });
  }

  return pathPolicy.scenario('Unhappy 1');
}

async function writeLog(catalystApp, entry, classificationHint) {
  const scenario = classifyLogScenario(entry, classificationHint);
  // Fresh inbound failures are also the durable replay queue. A 2xx hold
  // must never depend on a best-effort log, including mapping/claim holds.
  const requirePersistence = classificationHint?.requirePersistence
    || (entry.direction === 'EXTERNAL_CRM_TO_ZOHO' && entry.status === 'FAILED');

  const logRow = Object.fromEntries(Object.entries({
    ...entry,
    happy_unhappy_path_name: scenario.code || scenario.name,
    happy_unhappy_path_message: scenario.message,
    ...(scenario.priority ? { happy_unhappy_path_priority: scenario.priority } : {}),
  }).filter(([, value]) => value !== undefined));

  try {
    await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).insertRow(logRow);
  } catch (err) {
    // The P1 paths (Unhappy 3, Unhappy 8) were completely invisible
    // because happy_unhappy_path_priority did not exist on this table:
    // Catalyst rejected the whole insert and this catch swallowed it, so
    // the escalation ran but left no evidence at all. The column now
    // exists; this retry keeps the log row even if a future environment
    // is missing it, rather than losing the entire entry over one field.
    if (scenario.priority) {
      logger.error('crmIntegrationService', 'Log insert failed with priority set — retrying without it', err);
      try {
        const { happy_unhappy_path_priority, ...withoutPriority } = logRow;
        await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).insertRow(withoutPriority);
      } catch (retryErr) {
        logger.error('crmIntegrationService', 'Failed to write integration log', retryErr);
        if (requirePersistence) throw Object.assign(new Error('Inbound retry work could not be persisted'), { code: 'INBOUND_WORK_NOT_PERSISTED' });
      }
    } else {
      logger.error('crmIntegrationService', 'Failed to write integration log', err);
      if (requirePersistence) throw Object.assign(new Error('Inbound retry work could not be persisted'), { code: 'INBOUND_WORK_NOT_PERSISTED' });
    }
  }

  // Mirror the same classification onto the lead row itself, so
  // LeadDetailView's hero badge can read a stored value instead of
  // re-guessing the scenario from lead_status/sync_status. Only
  // attempted when this log entry is actually tied to a known Zoho
  // lead (zoho_lead_id) — TEST_CONNECTION and early validation
  // failures (bad webhook payload, no lead mapping yet) have no
  // zoho_lead_id and are skipped here; they're still fully visible in
  // the dealer's raw Activity Log via integration_logs, just not
  // mirrored onto any specific lead. An entry with no path (a skipped
  // update) leaves the lead's current path as it was.
  if (entry.zoho_lead_id && (scenario.code || scenario.name)) {
    try {
      const leadRows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT ROWID FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(entry.zoho_lead_id)}' LIMIT 1`
      );
      if (leadRows.length > 0) {
        const scenarioMirror = {
          ROWID: leadRows[0][LEADS_TABLE].ROWID,
          happy_unhappy_path_name: scenario.code || scenario.name,
          happy_unhappy_path_message: scenario.message,
          happy_unhappy_path_priority: scenario.priority || '',
        };
        try {
          await catalystApp.datastore().table(LEADS_TABLE).updateRow(scenarioMirror);
        } catch (mirrorErr) {
          // Preserve the path badge in environments that have not yet
          // provisioned the optional priority column.
          const { happy_unhappy_path_priority, ...withoutPriority } = scenarioMirror;
          await catalystApp.datastore().table(LEADS_TABLE).updateRow(withoutPriority);
        }
      }
    } catch (err) {
      logger.error('crmIntegrationService', `Failed to mirror scenario onto lead ${entry.zoho_lead_id}`, err);
    }
  }

  if (classificationHint?.notify && (scenario.code || scenario.name)?.startsWith('Unhappy')) {
    try {
      await integrationAlertService.notifyScenario(catalystApp, {
        scenarioCode: scenario.code || scenario.name,
        scenarioMessage: scenario.message,
        priority: scenario.priority,
        dealerCode: entry.dealer_code,
        leadId: entry.zoho_lead_id,
        customerName: classificationHint.leadRow?.customer_name,
        reason: classificationHint.reason || entry.error_message,
      });
    } catch (err) {
      logger.error('crmIntegrationService', `Failed to send ${scenario.code || scenario.name} alert`, err);
    }
  }
}

async function recordScenario(catalystApp, {
  scenarioCode,
  dealerCode,
  leadRow,
  direction = 'ZOHO_TO_EXTERNAL_CRM',
  operation = 'CREATE_LEAD',
  status,
  errorCode,
  reason,
  notify = false,
  externalLeadId,
  fieldChanges,
  integrationId,
}) {
  const scenario = pathPolicy.scenario(scenarioCode);

  // Same rule as holdOutboundLead: the caller has already worked out WHICH
  // field failed and why, so that detail belongs in error_message. This is
  // the field the lead's error panel and the Activity Log render, and
  // logging the bare code left the operator with "LEAD_VALIDATION_FAILED"
  // and no way to tell whether the problem was the mobile, the postcode or
  // something else. The register requires the error to name the field.
  const detailedError = errorCode && reason ? `${errorCode}: ${reason}` : (errorCode || undefined);

  return writeLog(catalystApp, {
    integration_id: integrationId,
    dealer_code: dealerCode || leadRow?.dealer_code,
    direction,
    operation,
    zoho_lead_id: leadRow?.crm_record_id,
    external_lead_id: externalLeadId,
    status: status || (scenario.type === 'happy' ? 'SUCCESS' : 'FAILED'),
    error_message: detailedError ? String(detailedError).slice(0, 500) : undefined,
    request_reference: crypto.randomUUID(),
    field_changes: fieldChanges ? JSON.stringify(fieldChanges) : undefined,
  }, { scenarioCode, notify, leadRow, reason });
}

/** A dealer's most recent integration_logs rows, newest first, with created_at. */
async function recentLogsForDealer(catalystApp, dealerCode, limit) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${INTEGRATION_LOGS_TABLE} WHERE dealer_code = '${safeQuoteForZcql(dealerCode)}' ORDER BY CREATEDTIME DESC LIMIT 0, ${limit}`
  );
  return rows.map((r) => {
    const log = r[INTEGRATION_LOGS_TABLE];
    return { ...log, created_at: log.CREATEDTIME };
  });
}

module.exports = {
  recentLogsForDealer,
  CONSENT_MISMATCH_ERROR_CODE,
  INVALID_DATA_ERROR_CODES,
  classifyLogScenario,
  writeLog,
  recordScenario,
};
