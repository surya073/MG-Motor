'use strict';

const crypto = require('crypto');
const logger = require('../../utils/logger');
const { toCatalystDateTime } = require('../../utils/dateFormat');
const crmAdapterFactory = require('./crmAdapterFactory');
const leadFingerprintService = require('./leadFingerprintService');
const pathPolicy = require('./pathPolicyService');
const integrationAlertService = require('./integrationAlertService');
const oemCrmService = require('../zohoCrmService');
const outboundSyncClaimService = require('./outboundSyncClaimService');
const dashboardStats = require('../dashboardStatsService');
const { withCrmApiLimit } = require('./crmApiConcurrencyLimiter');
const { classifyDealerError, isRetryableClass } = require('./dealerErrorClassifier');
const { getOutboundRetryConfig } = require('../../config/env');
const sentPayloadSnapshot = require('./sentPayloadSnapshot');
const { connectedCrmLabel } = require('./connectedCrmLabel');

// The parts of the sync engine this file was split into (see each file's header).
const {
  DEALER_INTEGRATIONS_TABLE, LEAD_INTEGRATIONS_TABLE, INTEGRATION_LOGS_TABLE, LEADS_TABLE, safeQuoteForZcql,
} = require('./integrationTables');
const {
  findDealerByCode, getIntegrationByDealerCode, getIntegrationsByDealerCode, getFieldMappings,
  findLeadMappingForIntegration, getStatusMappings,
} = require('./integrationRepository');
const {
  dealerPushFloor, isBeforeDealerStudioCutoff, isDealerPushPaused, isEnabled, newLeadSkipReason,
} = require('./dealerPushPolicy');
const { buildOutboundPayload, validateIntegrationConfiguration } = require('./outboundPayloadBuilder');
const { toZohoApiFields } = require('./oemFieldTranslation');
const { classifyLogScenario, recordScenario, writeLog } = require('./integrationLogService');
const {
  extractAffectedFieldNames, handleConsentMismatch, integrationUnavailable, markMappingHeld,
  readCurrentIntegration, resolveConsentValue, retireObsoleteMapping, stampDealerActionClock,
} = require('./leadIntegrationState');
const {
  PENDING_ENQUIRY_OUTCOME, acknowledgedLeadFields, deliveryAcknowledgementFields, isEmptyEnquiryOutcome,
  leadActivityDateFields, stampOemDealerIds,
} = require('./oemLeadWriteBack');
const { checkAndRecordWebhookEvent, markWebhookEventStatus } = require('./webhookEventStore');
const {
  canReplayFromStoredEvents, keepFusionStatusAhead, processInboundWebhook, processResolvedInboundLead,
  replayInboundLead, replayInboundLeadFromStoredEvent, setDealerStudioClaimRetryDelays,
} = require('./inboundLeadSyncService');

// A dealer that has switched lead updates off for MG (Fusion 403
// updates_not_enabled): the update is recorded as SKIPPED, not delivered.
const DEALER_UPDATES_DISABLED = 'DEALER_UPDATES_DISABLED';
const DEALER_UPDATES_DISABLED_MESSAGE = 'Update not applied: the dealer has switched lead updates off for MG';

// Unhappy 3 — Dealer Unavailable escalation window. A ZOHO_TO_EXTERNAL_CRM
// failure (Unhappy 1) that stays unresolved this long gets reclassified as
// Unhappy 3 / P1 on every subsequent failed attempt, without altering how
// or how often those attempts are retried (see recordOutboundFailureAndCheckEscalation).
//
// Configurable via the UNHAPPY_3_ESCALATION_WINDOW_MINUTES environment
// variable so it can be shortened for testing (e.g. set it to 5 in the
// Catalyst function's Environment Variables to see Unhappy 3 fire after
// 5 minutes instead of 24 hours) without touching this file. Remove the
// env var (or set it to 1440) to go back to the real 24h production window.
const DEFAULT_ESCALATION_WINDOW_MINUTES = 24 * 60; // 24 hours
const configuredEscalationMinutes = Number(process.env.UNHAPPY_3_ESCALATION_WINDOW_MINUTES);
const ESCALATION_WINDOW_MINUTES =
  Number.isFinite(configuredEscalationMinutes) && configuredEscalationMinutes > 0
    ? configuredEscalationMinutes
    : DEFAULT_ESCALATION_WINDOW_MINUTES;
const UNHAPPY_3_ESCALATION_WINDOW_MS = ESCALATION_WINDOW_MINUTES * 60 * 1000;

if (ESCALATION_WINDOW_MINUTES !== DEFAULT_ESCALATION_WINDOW_MINUTES) {
  logger.info(
    'crmIntegrationService',
    `Unhappy 3 escalation window overridden to ${ESCALATION_WINDOW_MINUTES} minute(s) via UNHAPPY_3_ESCALATION_WINDOW_MINUTES — remove this env var for the real 24h production window.`
  );
}
const DEALER_UNAVAILABLE_LEAD_STATUS = 'Dealer Unavailable';

// How far apart automatic retries are spaced while a lead is sitting in
// FAILED/FAILED_CRITICAL — read by outboundRetryScheduler.js's sweep via
// lead_integrations.next_retry_at. Same override pattern as the
// escalation window, for testing (OUTBOUND_RETRY_INTERVAL_MINUTES).
const DEFAULT_RETRY_INTERVAL_MINUTES = 15;
const configuredRetryMinutes = Number(process.env.OUTBOUND_RETRY_INTERVAL_MINUTES);
const RETRY_INTERVAL_MINUTES =
  Number.isFinite(configuredRetryMinutes) && configuredRetryMinutes > 0
    ? configuredRetryMinutes
    : DEFAULT_RETRY_INTERVAL_MINUTES;

if (RETRY_INTERVAL_MINUTES !== DEFAULT_RETRY_INTERVAL_MINUTES) {
  logger.info(
    'crmIntegrationService',
    `Outbound retry interval overridden to ${RETRY_INTERVAL_MINUTES} minute(s) via OUTBOUND_RETRY_INTERVAL_MINUTES.`
  );
}

/**
 * crmIntegrationService.js
 * -----------------------------------------------------------------------
 * Outbound sync, MG -> dealer CRM: decides whether and how an MG lead is
 * sent to the dealer (create / update / hold / retry / escalate to
 * Unhappy 3) and records the result on lead_integrations. Does not know HTTP
 * specifics of any CRM (adapter's job) or Zoho API specifics
 * (zohoCrmService's job).
 *
 * It is also the sync engine's public entry point: it re-exports the
 * inbound functions (inboundLeadSyncService.js) and the shared reads, so
 * callers only ever require this file.
 *
 * IMPORTANT: everywhere below, "zohoLead" / "leadRow" refers to a row
 * shaped exactly like leadSyncService.js's `leads` table — i.e. fields
 * are dealer_code, customer_name, mobile_number, email_address,
 * vehicle_model, lead_source, lead_status, last_status_update,
 * crm_record_id, ROWID, plus the enquiry fields mapped in
 * leadSyncService. This is our
 * OWN internal naming (matches the Catalyst table), NOT Zoho's CRM API
 * field names (Dealer_Code, First_Name, Last_Name, etc — those only
 * exist at the zohoCrmService boundary). Admin-configured field mappings map
 * FROM these internal names TO the external CRM's field names.
 */

/**
 * Produces a PII-safe shape summary of a dealer CRM's response — key
 * PATHS only ("data.record.uuid"), never values — so a DEALER_ACK_
 * MISSING_ID failure (the adapter got a successful response but no field
 * our code recognizes as the created record's ID) can tell an operator
 * exactly what the dealer's response actually looked like, directly in
 * the Activity Log's error message, without guessing at or logging the
 * customer data the response may echo back. Added after the Fusion SD
 * integration hit this in production: the adapter was built without
 * documentation of Fusion's real success-response shape (see
 * fusionSdAdapter.js's header comment), and blindly adding more guessed
 * field names would repeat the exact mistake that caused this.
 */
function summarizeResponseShape(value, depth = 4, prefix = '') {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    return value.length === 0
      ? [`${prefix || '(root)'}: []`]
      : summarizeResponseShape(value[0], depth, `${prefix}[0]`);
  }
  // PII safety: a leaf VALUE is only ever shown for the ROOT of the
  // response (prefix === '', i.e. the entire body IS that primitive —
  // the "bare ID as the whole body" case). Any NESTED leaf (prefix set)
  // shows only its key PATH, exactly like every other field here — an
  // earlier version of this function leaked nested string leaf VALUES
  // (e.g. a customer's name sitting next to an unrecognized ID field)
  // into this error message before this was caught by its own test.
  if (typeof value === 'string') {
    if (prefix !== '') return [prefix];
    const trimmed = value.trim();
    if (!trimmed) return ['(root): "" (empty string)'];
    // A non-empty, non-JSON string body is a real (if less common) REST
    // convention worth distinguishing from a genuinely empty body — some
    // lightweight APIs return just the bare created-record ID as plain
    // text. Truncated defensively in case it's actually a long error page
    // or similar, not because it's expected to contain customer data
    // (this is the dealer CRM's OWN response, not an echo of the request).
    const preview = trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
    return [`(root): string(len=${trimmed.length}) "${preview}"`];
  }
  if (typeof value !== 'object') return prefix ? [prefix] : [`(root): ${typeof value}(${value})`];
  const keys = Object.keys(value);
  if (keys.length === 0) return [`${prefix || '(root)'}: {}`];
  // Fully expands dotted paths (e.g. "data.record.uuid") rather than
  // collapsing once the depth limit is hit — an operator reading this in
  // the Activity Log needs the exact field name, not a truncated hint.
  // depth=4 just bounds recursion on a pathological/circular response;
  // real CRM payloads are rarely nested deeper than 2-3 levels.
  if (depth <= 0) return [prefix || '(root)'];
  return keys.flatMap((key) => {
    const path = prefix ? `${prefix}.${key}` : key;
    const nested = summarizeResponseShape(value[key], depth - 1, path);
    return nested.length > 0 ? nested : [path];
  });
}

// OUTBOUND_RETRY_POLICY=classified: after the Nth failed attempt in a row the
// next retry waits 2, 5, 15, 30, 60, 120, 240, then 360 minutes, each ±20% so
// leads that failed together do not all retry in the same minute. A dealer's
// Retry-After (seconds) is honoured when it is longer, up to the same 6 hours.
const RETRY_BACKOFF_MINUTES = [2, 5, 15, 30, 60, 120, 240];
const MAX_RETRY_BACKOFF_MINUTES = 360;

function retryDelayMs(attempt, retryAfterSeconds) {
  const base = RETRY_BACKOFF_MINUTES[attempt - 1] ?? MAX_RETRY_BACKOFF_MINUTES;
  const jittered = base * (0.8 + Math.random() * 0.4);
  const dealerMinutes = Number(retryAfterSeconds) > 0 ? Number(retryAfterSeconds) / 60 : 0;
  return Math.min(MAX_RETRY_BACKOFF_MINUTES, Math.max(jittered, dealerMinutes)) * 60 * 1000;
}

/**
 * Tracks how long an OUTBOUND (ZOHO_TO_EXTERNAL_CRM) sync has been
 * continuously failing for a given lead, using lead_integrations as the
 * source of truth — one row per zoho_lead_id, created here even if a
 * lead has never successfully synced out yet.
 *
 * Uses the failure_streak_started_at / retry_count / next_retry_at /
 * last_attempted_at / last_error columns that already existed in this
 * table (evidently provisioned for exactly this), rather than adding
 * new ones. next_retry_at is what outboundRetryScheduler.js's sweep
 * reads to decide when to try this lead again automatically — this is
 * the actual "keep retrying" mechanism; nothing else in the codebase
 * re-attempts a failed outbound sync on its own.
 *
 * - First failure in a streak (no failure_streak_started_at yet, or the
 *   row was previously SYNCED): stamps failure_streak_started_at,
 *   sync_status FAILED. This is exactly today's Unhappy 1 path.
 * - Same failure persisting, still inside the escalation window: leaves
 *   failure_streak_started_at untouched, still Unhappy 1.
 * - Same failure crossing the window: sync_status flips to
 *   FAILED_CRITICAL (once) and every call from here on returns
 *   escalate:true, so the caller logs Unhappy 3 on this and all
 *   subsequent failed retries until a success resets the row.
 *
 * With OUTBOUND_RETRY_POLICY=classified (config/env.js), retries back off
 * (retryDelayMs) and stop as RETRY_EXHAUSTED when the failure is AUTH or
 * PERMANENT (dealerErrorClassifier) or the attempt/age limits are reached.
 * The retry sweep only reads FAILED/FAILED_CRITICAL rows, so stopped rows
 * wait for an admin replay or the next change to the lead.
 *
 * Requires a 'FAILED_CRITICAL' value alongside 'FAILED'/'SYNCED'/
 * 'PENDING' on lead_integrations.sync_status.
 */
async function recordOutboundFailureAndCheckEscalation(catalystApp, integration, zohoLeadId, err) {
  const mappingTable = catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE);
  const now = new Date();
  const lastError = (err?.code || err?.message || 'EXTERNAL_CRM_ERROR').slice(0, 500);
  const retryPolicy = getOutboundRetryConfig();
  const errorClass = classifyDealerError(err);

  // No mapping row yet (e.g. the very first CREATE_LEAD attempt failed): one
  // is inserted below, with external_crm_lead_id unset, so the next retry is
  // still a create.
  const existingMapping = await findLeadMappingForIntegration(catalystApp, integration, zohoLeadId);

  // A new failure streak starts when the row was healthy or never failed.
  const isNewStreak = !existingMapping?.failure_streak_started_at || existingMapping.sync_status === 'SYNCED';
  const streakStartedAt = isNewStreak ? toCatalystDateTime(now) : existingMapping.failure_streak_started_at;
  const retryCount = isNewStreak ? 1 : (parseInt(existingMapping.retry_count, 10) || 0) + 1;
  const streakStart = pathPolicy.parseTimestamp(streakStartedAt);
  const elapsedMs = streakStart ? now.getTime() - streakStart.getTime() : 0;
  // ESCALATION_TRANSIENT_ONLY: only a dealer-side outage (TRANSIENT) of a
  // lead the dealer has not received yet escalates to Dealer Unavailable.
  // Our queue being full, a create accepted without an id, and a failed
  // update of a lead the dealer already has keep retrying without changing
  // the lead's business status.
  const mayEscalate = !retryPolicy.escalationTransientOnly
    || (errorClass === 'TRANSIENT' && !existingMapping?.external_crm_lead_id);
  const crossesEscalationWindow = mayEscalate && !isNewStreak && elapsedMs >= UNHAPPY_3_ESCALATION_WINDOW_MS;
  const wasCritical = existingMapping?.sync_status === 'FAILED_CRITICAL';

  // Classified policy only: stop retrying when it cannot help, or at the limits.
  let stopped = null;
  if (retryPolicy.classified) {
    if (!isRetryableClass(errorClass)) stopped = 'NOT_RETRYABLE';
    else if (retryCount >= retryPolicy.maxAttempts) stopped = 'ATTEMPT_LIMIT';
    else if (elapsedMs >= retryPolicy.maxAgeHours * 60 * 60 * 1000) stopped = 'AGE_LIMIT';
  }
  const nextRetryAt = new Date(now.getTime() + (
    retryPolicy.classified ? retryDelayMs(retryCount, err?.vendor?.retryAfter) : RETRY_INTERVAL_MINUTES * 60 * 1000
  ));

  const failureFields = {
    sync_status: stopped ? 'RETRY_EXHAUSTED' : (crossesEscalationWindow ? 'FAILED_CRITICAL' : 'FAILED'),
    ...(isNewStreak ? { failure_streak_started_at: streakStartedAt } : {}),
    retry_count: String(retryCount),
    next_retry_at: toCatalystDateTime(nextRetryAt),
    last_attempted_at: toCatalystDateTime(now),
    last_error: lastError,
  };
  if (existingMapping) {
    await mappingTable.updateRow({ ROWID: existingMapping.ROWID, ...failureFields });
  } else {
    await mappingTable.insertRow({
      dealer_code: integration.dealer_code,
      zoho_lead_id: zohoLeadId,
      integration_id: integration.ROWID,
      ...failureFields,
    });
  }

  return {
    escalate: crossesEscalationWindow,
    firstFailure: isNewStreak,
    newEscalation: crossesEscalationWindow && !wasCritical,
    existingMapping: existingMapping || null,
    errorClass,
    retryCount,
    // Set when retries stop (RETRY_EXHAUSTED): NOT_RETRYABLE, ATTEMPT_LIMIT or AGE_LIMIT.
    stopped,
    nextRetryAt: stopped ? null : nextRetryAt,
  };
}

/**
 * Builds the Unhappy 3 alert detail the register requires: dealer,
 * failure start, duration, affected lead count and IDs, retry count and
 * the last API error. Never throws — an alert with less detail is better
 * than no alert.
 */
async function describeEscalation(catalystApp, integration, escalation, err, reason) {
  const mapping = escalation.existingMapping || {};
  const streakStart = pathPolicy.parseTimestamp(mapping.failure_streak_started_at);
  const durationMinutes = streakStart
    ? Math.max(0, Math.round((Date.now() - streakStart.getTime()) / 60000))
    : null;
  const retryCount = (parseInt(mapping.retry_count, 10) || 0) + 1;
  const apiError = err.response?.status
    ? `HTTP ${err.response.status} ${reason}`
    // DEALER_ACK_MISSING_ID's `reason` already embeds err.message (see
    // its construction in the caller) — guard against appending it a
    // second time here.
    : `${reason}${err.message && err.message !== reason && !reason.includes(err.message) ? ` (${err.message})` : ''}`;

  let affected = [];
  try {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT zoho_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND sync_status IN ('FAILED', 'FAILED_CRITICAL') LIMIT 0, 300`
    );
    affected = rows.map((row) => row[LEAD_INTEGRATIONS_TABLE].zoho_lead_id).filter(Boolean);
  } catch (lookupErr) {
    logger.error('crmIntegrationService', 'Failed to list affected leads for Unhappy 3 alert', lookupErr);
  }

  return [
    `Dealer ${integration.dealer_code} unavailable`,
    `failure started ${streakStart ? streakStart.toISOString() : 'unknown'}`,
    `duration ${durationMinutes ?? 'unknown'} min`,
    `affected leads ${affected.length}${affected.length ? ` (${affected.join(', ')})` : ''}`,
    `retry count ${retryCount}`,
    `last API error ${apiError}`,
  ].join('; ').slice(0, 1500);
}

async function setLeadSyncState(catalystApp, leadRow, syncStatus) {
  if (!leadRow?.ROWID) return;
  try {
    await catalystApp.datastore().table(LEADS_TABLE).updateRow({
      ROWID: leadRow.ROWID,
      sync_status: syncStatus,
      last_synced_at: toCatalystDateTime(),
    });
  } catch (err) {
    logger.error('crmIntegrationService', `Failed to set ${syncStatus} on lead ${leadRow.crm_record_id}`, err);
  }
}

async function holdOutboundLead(catalystApp, integration, leadRow, {
  scenarioCode,
  errorCode,
  reason,
  syncStatus,
  notify = true,
}) {
  const requestReference = crypto.randomUUID();
  await setLeadSyncState(catalystApp, leadRow, syncStatus);

  // A lead that once failed delivery keeps a FAILED/FAILED_CRITICAL
  // mapping row, which is exactly what the retry sweep selects. If the
  // retry now stops at a hold (bad data, consent, routing) instead of a
  // delivery failure, leaving that row FAILED made every sweep re-hold
  // it and re-send the same alert — every 2 minutes under the Happy 4
  // fast-recovery cron. Parking the row as HELD takes it out of the
  // retry queue; correcting the lead in MG re-syncs it normally.
  if (integration?.ROWID && leadRow.crm_record_id) {
    try {
      const mapping = await findLeadMappingForIntegration(catalystApp, integration, leadRow.crm_record_id);
      if (mapping && ['FAILED', 'FAILED_CRITICAL'].includes(mapping.sync_status)) {
        await markMappingHeld(catalystApp, mapping.ROWID, errorCode);
      }
    } catch (err) {
      logger.error('crmIntegrationService', `Failed to park retry row for ${leadRow.crm_record_id}`, err);
    }
  }

  // The caller already worked out WHICH field failed and WHY; logging only
  // the bare code threw that away, leaving the operator with
  // "LEAD_VALIDATION_FAILED" and no way to tell whether the problem was the
  // mobile, the postcode or something else. The register is explicit that
  // the error must name the field and that the operator must be able to see
  // the exact field, correct it and reprocess. error_message is what the
  // lead record's error panel and the Activity Log display, so the detail
  // belongs there and not only in the alert body.
  const detailedError = reason ? `${errorCode}: ${reason}` : errorCode;

  await writeLog(catalystApp, {
    integration_id: integration?.ROWID,
    dealer_code: leadRow.dealer_code || integration?.dealer_code,
    direction: 'ZOHO_TO_EXTERNAL_CRM',
    operation: 'CREATE_LEAD',
    zoho_lead_id: leadRow.crm_record_id,
    status: 'FAILED',
    error_message: detailedError.slice(0, 500),
    request_reference: requestReference,
  }, { scenarioCode, notify, leadRow, reason });
  return { skipped: true, held: true, reason: errorCode, scenarioCode };
}

async function syncLeadToExternalCrm(catalystApp, integration, leadRow) {
  const zohoLeadId = leadRow.crm_record_id;
  // Every push (new-lead webhook, edits, retry sweep, reconciliation, replay) comes
  // through here. A lead created before this Dealer Studio dealer was connected is
  // never created in Dealer Studio: no hold, alert or retry. One already pushed (it
  // has a dealer lead id) keeps syncing its updates. A failed lookup also skips: the
  // lead is looked at again on its next event, and nothing is created by mistake.
  const skipReason = newLeadSkipReason(integration, leadRow);
  if (skipReason) {
    let alreadyPushed = false;
    try {
      const mapping = await findLeadMappingForIntegration(catalystApp, integration, zohoLeadId);
      alreadyPushed = Boolean(mapping?.external_crm_lead_id);
    } catch (err) {
      logger.error('crmIntegrationService', `Could not check whether lead ${zohoLeadId} is already in ${integration.crm_type}; not pushed`, err);
    }
    if (!alreadyPushed) {
      logger.info('crmIntegrationService', `Lead ${zohoLeadId} (dealer ${integration.dealer_code}) not pushed to ${integration.crm_type}: ${skipReason}.`);
      return { skipped: true, reason: skipReason };
    }
  }
  const requestReference = crypto.randomUUID();
  const outcome = await outboundSyncClaimService.withOutboundSyncClaim(
    catalystApp, integration.ROWID, zohoLeadId, requestReference,
    async () => {
      // These reads are mandatory even when the legacy claim fail-open override
      // is used. Never send a caller's stale consent/assignment after a read failure.
      let currentLead, currentIntegration, currentDealer;
      try {
        [currentLead, currentIntegration, currentDealer] = await Promise.all([
          rereadLead(catalystApp, leadRow), readCurrentIntegration(catalystApp, integration),
          findDealerByCode(catalystApp, integration.dealer_code),
        ]);
      } catch (err) {
        // The first delivery may not have a mapping yet. Retain local-read
        // failures as retryable work without sending or rewriting lead state.
        err.code = 'CURRENT_STATE_UNAVAILABLE';
        await recordOutboundFailureAndCheckEscalation(catalystApp, integration, zohoLeadId, err);
        throw err;
      }
      if (!currentLead || currentLead.sync_status === 'Removed') {
        return retireObsoleteMapping(catalystApp, integration, zohoLeadId, 'LEAD_REMOVED');
      }
      if (!currentIntegration || currentIntegration.dealer_code !== currentLead.dealer_code
        || integration.dealer_code !== currentLead.dealer_code) {
        return retireObsoleteMapping(catalystApp, integration, zohoLeadId, 'DEALER_ROUTING_INVALID');
      }
      return validateAndDispatchOutbound(catalystApp, currentIntegration, currentLead, requestReference, currentDealer);
    }
  );
  if (outcome?.skipped && outcome.reason === 'CLAIM_UNAVAILABLE') {
    try {
      await recordOutboundFailureAndCheckEscalation(
        catalystApp, integration, zohoLeadId,
        Object.assign(new Error('Sync claim could not be stored; delivery deferred'), { code: 'CLAIM_UNAVAILABLE' })
      );
    } catch (err) {
      logger.error('crmIntegrationService', `Could not queue lead ${zohoLeadId} for retry after a claim failure`, err);
    }
  }
  return outcome;
}

async function validateAndDispatchOutbound(catalystApp, integration, leadRow, requestReference, dealer) {
  const zohoLeadId = leadRow.crm_record_id;
  if (!isEnabled(integration.outbound_enabled)) {
    return holdOutboundLead(catalystApp, integration, leadRow, {
      scenarioCode: 'Unhappy 5',
      errorCode: 'OUTBOUND_DISABLED',
      reason: 'Outbound delivery is disabled for the assigned dealer integration.',
      syncStatus: 'ROUTING_HOLD',
    });
  }

  const deliveryValidation = pathPolicy.validateLeadForDelivery(leadRow);

  if (deliveryValidation.routingIssue) {
    return holdOutboundLead(catalystApp, integration, leadRow, {
      scenarioCode: 'Unhappy 5',
      errorCode: 'DEALER_ROUTING_INVALID',
      reason: deliveryValidation.routingIssue?.rule || 'The lead dealer does not match the selected integration.',
      syncStatus: 'ROUTING_HOLD',
    });
  }

  const consentValue = resolveConsentValue(leadRow.accept_privacy_policy);
  if (consentValue !== true) {
    return handleConsentMismatch(
      catalystApp,
      integration,
      leadRow,
      zohoLeadId,
      requestReference,
      'OUTBOUND',
      consentValue
    );
  }

  if (deliveryValidation.issues.length > 0) {
    // Include the rejected value, masked, so the operator can see what the
    // record actually holds without the error panel leaking full customer
    // data (register, Unhappy 2 edge case f).
    const reason = deliveryValidation.issues
      .map((issue) => {
        const shown = pathPolicy.maskSensitiveValue(issue.field, issue.value);
        const seen = shown === '' || shown === undefined || shown === null ? 'empty' : `"${shown}"`;
        return `${issue.field} is ${seen} — ${issue.rule}`;
      })
      .join('; ');

    return holdOutboundLead(catalystApp, integration, leadRow, {
      scenarioCode: 'Unhappy 2',
      errorCode: 'LEAD_VALIDATION_FAILED',
      reason,
      syncStatus: 'VALIDATION_HOLD',
    });
  }

  // MG Dealer Master owns trading/renewal status. Lead Exchange only
  // verifies that the routed dealer still exists and has not been removed;
  // it must not silently reject statuses such as "Renewal Review".
  const dealerIsActive = dealer && dealer.sync_status !== 'Removed';
  if (!dealerIsActive || integrationUnavailable(integration, 'outbound')) {
    return holdOutboundLead(catalystApp, integration, leadRow, {
      scenarioCode: 'Unhappy 5',
      errorCode: 'DEALER_CONFIGURATION_INVALID',
      reason: !dealerIsActive
        ? 'The assigned dealer is missing or inactive in Dealer Master.'
        : `The dealer integration is ${integration.status}.`,
      syncStatus: 'ROUTING_HOLD',
    });
  }

  return attemptExternalCrmSync(catalystApp, integration, leadRow, zohoLeadId, requestReference);
}

async function rereadLead(catalystApp, leadRow) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(leadRow.crm_record_id)}' LIMIT 1`
  );
  return rows[0]?.[LEADS_TABLE] || null;
}

// True when this integration's latest outbound update was already refused
// as DEALER_UPDATES_DISABLED, i.e. the current stretch of refusals has
// already been alerted. A successful update in between starts a new one.
async function dealerUpdatesAlreadyDisabled(catalystApp, integration) {
  try {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, CREATEDTIME, status, error_message FROM ${INTEGRATION_LOGS_TABLE} WHERE integration_id = ${integration.ROWID} ` +
        `AND direction = 'ZOHO_TO_EXTERNAL_CRM' AND operation = 'UPDATE_LEAD' AND status IN ('SUCCESS', 'SKIPPED') ` +
        'ORDER BY CREATEDTIME DESC, ROWID DESC LIMIT 1'
    );
    const latest = rows[0]?.[INTEGRATION_LOGS_TABLE];
    return latest?.status === 'SKIPPED' && latest.error_message === DEALER_UPDATES_DISABLED;
  } catch (err) {
    // A failed lookup must never swallow the alert.
    logger.error('crmIntegrationService', `Updates-disabled lookup failed for integration ${integration.ROWID}`, err);
    return false;
  }
}

/**
 * The dealer refused an update because lead updates are switched off for
 * MG (Fusion 403 updates_not_enabled), so nothing was applied. The lead is
 * not marked SYNCED and no recovery is recorded: the lead and the
 * integration keep their previous state. A mapping that was waiting to retry
 * (FAILED / FAILED_CRITICAL) is parked as HELD (Q6, 13 Oct 2026), so the
 * retry sweep stops re-sending the refused update on every run; the lead's
 * next MG edit or a manual Retry sync sends it again. The skip is logged,
 * and admins get one alert per stretch of refused updates for the
 * integration.
 */
async function recordSkippedUpdate(catalystApp, integration, zohoLeadId, existingMapping, result, requestReference) {
  const alreadyAlerted = await dealerUpdatesAlreadyDisabled(catalystApp, integration);

  if (['FAILED', 'FAILED_CRITICAL'].includes(existingMapping.sync_status)) {
    await markMappingHeld(catalystApp, existingMapping.ROWID, DEALER_UPDATES_DISABLED);
  }

  await writeLog(catalystApp, {
    integration_id: integration.ROWID,
    dealer_code: integration.dealer_code,
    direction: 'ZOHO_TO_EXTERNAL_CRM',
    operation: 'UPDATE_LEAD',
    zoho_lead_id: zohoLeadId,
    external_lead_id: existingMapping.external_crm_lead_id,
    status: 'SKIPPED',
    http_status: result.httpStatus,
    error_message: DEALER_UPDATES_DISABLED,
    request_reference: requestReference,
    field_changes: result.vendor ? JSON.stringify([{ field: 'dealer_error', ...result.vendor }]) : undefined,
  }, { scenarioMessage: DEALER_UPDATES_DISABLED_MESSAGE });

  if (!alreadyAlerted) {
    try {
      await integrationAlertService.notifyScenario(catalystApp, {
        scenarioCode: 'Dealer updates disabled',
        scenarioMessage: "MG updates to this dealer's leads are not being applied",
        dealerCode: integration.dealer_code,
        reason: `${DEALER_UPDATES_DISABLED}: the dealer CRM refused an update (lead updates are switched off for MG). Ask the dealer to enable lead updates for MG.`,
      });
    } catch (err) {
      logger.error('crmIntegrationService', `Failed to send the updates-disabled alert for dealer ${integration.dealer_code}`, err);
    }
  }

  return { skipped: true, reason: DEALER_UPDATES_DISABLED };
}

/**
 * C1 (Fusion SD only): the dealer accepted a create (2xx) but returned no
 * lead id we can trust. It may well hold the lead now, so creating it again
 * could duplicate it. The mapping becomes ACK_UNRESOLVED, which nothing
 * re-creates (see attemptExternalCrmSync) and the retry sweep never reads,
 * until an admin links the dealer's lead id (linkUnresolvedLead). The hash
 * of the payload sent identifies the submission without storing customer
 * data.
 */
async function recordUnresolvedAcknowledgement(catalystApp, integration, leadRow, existingMapping, {
  payload, result, acknowledgementError, requestReference, attemptStartedAt,
}) {
  const zohoLeadId = leadRow.crm_record_id;
  const now = new Date();
  const mappingFields = {
    sync_status: 'ACK_UNRESOLVED',
    last_attempted_at: toCatalystDateTime(now),
    last_error: 'DEALER_ACK_MISSING_ID',
  };
  const mappingTable = catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE);
  if (existingMapping) {
    await mappingTable.updateRow({ ROWID: existingMapping.ROWID, ...mappingFields });
  } else {
    await mappingTable.insertRow({
      dealer_code: integration.dealer_code,
      zoho_lead_id: zohoLeadId,
      integration_id: integration.ROWID,
      ...mappingFields,
    });
  }
  await setLeadSyncState(catalystApp, leadRow, 'ACK_UNRESOLVED');

  const reason = `DEALER_ACK_MISSING_ID: ${acknowledgementError.message}`.slice(0, 500);
  await writeLog(catalystApp, {
    integration_id: integration.ROWID,
    dealer_code: integration.dealer_code,
    direction: 'ZOHO_TO_EXTERNAL_CRM',
    operation: 'CREATE_LEAD',
    zoho_lead_id: zohoLeadId,
    status: 'FAILED',
    http_status: result.httpStatus,
    error_message: reason,
    request_reference: requestReference,
    field_changes: JSON.stringify([
      {
        field: 'delivery_timing',
        sent_at: attemptStartedAt.toISOString(),
        failed_at: now.toISOString(),
        duration_ms: now.getTime() - attemptStartedAt.getTime(),
      },
      { field: 'submitted_payload', sha256: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') },
    ]),
  }, { scenarioCode: 'Unhappy 11', notify: true, leadRow, reason });

  return { skipped: true, reason: 'ACK_UNRESOLVED', scenarioCode: 'Unhappy 11' };
}

/**
 * Links an ACK_UNRESOLVED lead to the dealer lead id an admin looked up, and
 * completes the delivery as a create would have (Happy 1): the mapping is
 * SYNCED with the id, so later edits are sent as updates, and MG records the
 * dealer acknowledgement ("Not Contacted"). If that write-back fails, the
 * next sync of the lead retries it (last_error ZOHO_ACK_UPDATE_FAILED).
 */
async function linkUnresolvedLead(catalystApp, integration, leadRow, externalLeadId) {
  const zohoLeadId = leadRow.crm_record_id;
  const mapping = await findLeadMappingForIntegration(catalystApp, integration, zohoLeadId);
  if (mapping?.sync_status !== 'ACK_UNRESOLVED') {
    const err = new Error(`Lead ${zohoLeadId} is not waiting for its dealer lead id`);
    err.code = 'LEAD_NOT_UNRESOLVED';
    throw err;
  }

  const mappingTable = catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE);
  await mappingTable.updateRow({
    ROWID: mapping.ROWID,
    external_crm_lead_id: externalLeadId,
    sync_status: 'SYNCED',
    last_synced_at: toCatalystDateTime(),
    last_sync_direction: 'ZOHO_TO_EXTERNAL_CRM',
    retry_count: '0',
    last_error: '',
  });
  // Delivered now: the dealer's SLA clock starts (Batch 7).
  await stampDealerActionClock(catalystApp, mapping.ROWID);

  let acknowledged = true;
  const acknowledgement = deliveryAcknowledgementFields(integration, leadRow);
  try {
    await oemCrmService.updateOemLead(zohoLeadId, acknowledgement);
    await stampOemDealerIds(zohoLeadId, externalLeadId, leadRow.ROWID);
  } catch (err) {
    acknowledged = false;
    logger.error('crmIntegrationService', `Acknowledgement write-back failed for linked lead ${zohoLeadId}`, err);
    await mappingTable.updateRow({ ROWID: mapping.ROWID, last_error: 'ZOHO_ACK_UPDATE_FAILED' });
  }
  if (leadRow.ROWID) {
    await catalystApp.datastore().table(LEADS_TABLE).updateRow({
      ROWID: leadRow.ROWID,
      ...(acknowledged ? acknowledgedLeadFields(acknowledgement) : {}),
      sync_status: 'SYNCED',
      last_synced_at: toCatalystDateTime(),
      ...(leadRow.dealer_crm_record_id ? {} : { dealer_crm_record_id: externalLeadId }),
    });
  }

  await writeLog(catalystApp, {
    integration_id: integration.ROWID,
    dealer_code: integration.dealer_code,
    direction: 'ZOHO_TO_EXTERNAL_CRM',
    operation: 'CREATE_LEAD',
    zoho_lead_id: zohoLeadId,
    external_lead_id: externalLeadId,
    status: acknowledged ? 'SUCCESS' : 'FAILED',
    error_message: acknowledged ? undefined : 'ZOHO_ACK_UPDATE_FAILED',
    request_reference: crypto.randomUUID(),
  }, acknowledged
    ? { scenarioCode: 'Happy 1', scenarioMessage: `Linked by an admin to the dealer's lead ${externalLeadId}` }
    : { scenarioCode: 'Unhappy 4', notify: true, leadRow, reason: 'ZOHO_ACK_UPDATE_FAILED' });

  return { ok: true, externalLeadId, acknowledged };
}

/**
 * An admin replays a lead whose automatic retries stopped (RETRY_EXHAUSTED):
 * its attempt count and failure streak start again and it is sent now. A
 * success is recorded as a recovery (Happy 4); a failure is counted afresh.
 * An ACK_UNRESOLVED lead is not replayable: a new create could duplicate it.
 */
async function replayStoppedLead(catalystApp, integration, leadRow) {
  const mapping = await findLeadMappingForIntegration(catalystApp, integration, leadRow.crm_record_id);
  if (mapping?.sync_status !== 'RETRY_EXHAUSTED') {
    const err = new Error(`Lead ${leadRow.crm_record_id} has no stopped delivery to replay`);
    err.code = 'LEAD_NOT_REPLAYABLE';
    throw err;
  }
  await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
    ROWID: mapping.ROWID,
    sync_status: 'FAILED',
    retry_count: '0',
    failure_streak_started_at: '',
  });
  return syncLeadToExternalCrm(catalystApp, integration, leadRow);
}

async function attemptExternalCrmSync(catalystApp, integration, leadRow, zohoLeadId, requestReference) {
  let operation = 'CREATE_LEAD';
  let existingMapping = null;
  let attemptStartedAt = null;

  try {
    const [fieldMappings, statusMappings, currentMapping] = await Promise.all([
      getFieldMappings(catalystApp, integration.ROWID),
      getStatusMappings(catalystApp, integration.ROWID),
      findLeadMappingForIntegration(catalystApp, integration, zohoLeadId),
    ]);
    existingMapping = currentMapping;
    // C1: the dealer may already hold this lead (it accepted the create but
    // returned no id), so it is never created again, by a retry or a later
    // edit. An admin links the dealer's lead id instead (linkUnresolvedLead).
    if (existingMapping?.sync_status === 'ACK_UNRESOLVED' && !existingMapping.external_crm_lead_id) {
      logger.info('crmIntegrationService', `Lead ${zohoLeadId} waits for its dealer lead id to be linked; not re-created.`);
      return { skipped: true, reason: 'ACK_UNRESOLVED' };
    }
    operation = existingMapping?.external_crm_lead_id ? 'UPDATE_LEAD' : 'CREATE_LEAD';
    const configuration = validateIntegrationConfiguration(
      integration,
      fieldMappings,
      statusMappings,
      leadRow.lead_status
    );
    if (!configuration.valid) {
      const configError = new Error(`Incomplete dealer integration: ${configuration.missingConfig.join(', ')}`);
      configError.code = 'INVALID_CRM_CONFIGURATION';
      throw configError;
    }
    const payload = buildOutboundPayload(leadRow, fieldMappings, statusMappings, {
      crmType: integration.crm_type,
      operation,
    });
    if (integration.crm_type === 'FUSION_SD' && operation === 'UPDATE_LEAD') {
      await keepFusionStatusAhead(catalystApp, payload, fieldMappings, zohoLeadId);
    }
    const adapter = crmAdapterFactory.getAdapter(integration.crm_type);
    const enquiryIdFieldMapping = fieldMappings.find(
      (mapping) => mapping.source_field === 'enquiry_id' && mapping.target_field
    );

    const outboundFingerprint = leadFingerprintService.computeFingerprint(leadRow, fieldMappings);
    if (
      existingMapping &&
      existingMapping.last_sync_direction === 'EXTERNAL_CRM_TO_ZOHO' &&
      existingMapping.last_sync_source_hash === outboundFingerprint
    ) {
      logger.info(
        'crmIntegrationService',
        `Outbound echo suppressed for lead ${zohoLeadId} (dealer ${integration.dealer_code}).`
      );
      return { skipped: true, reason: 'ECHO_SUPPRESSED_OUTBOUND' };
    }

    let result;
    attemptStartedAt = new Date();
    if (existingMapping?.external_crm_lead_id) {
      operation = 'UPDATE_LEAD';
      // FUSION_CHANGES_ONLY_PATCH (Batch 10): send only what changed since
      // the last successful send (the snapshot), so fields the dealer
      // maintains (its status) are not re-sent over the dealer's own values;
      // a retry thus delivers MG's pending change alone (Q33). With no
      // snapshot the full lead is sent. With nothing changed, a lead in sync
      // sends nothing, while a retry still sends the full lead so its
      // recovery steps (e.g. the MG acknowledgement) run.
      let updatePayload = payload;
      const previous = sentPayloadSnapshot.usesChangesOnlyPatch(integration)
        ? sentPayloadSnapshot.read(existingMapping)
        : null;
      if (previous) {
        const changes = sentPayloadSnapshot.changedFields(previous, payload);
        if (Object.keys(changes).length > 0) {
          updatePayload = changes;
        } else if (existingMapping.sync_status === 'SYNCED') {
          logger.info('crmIntegrationService', `Nothing new to send for lead ${zohoLeadId} (dealer ${integration.dealer_code}); no update sent.`);
          // The dealer already has everything: the lead is in sync, not
          // PENDING (lead sync marks an edited lead PENDING before sending).
          await setLeadSyncState(catalystApp, leadRow, 'SYNCED');
          return { skipped: true, reason: 'NO_CHANGES_TO_SEND' };
        }
      }
      result = await withCrmApiLimit(integration.crm_type, () => adapter.updateLead(
        catalystApp,
        integration,
        existingMapping.external_crm_lead_id,
        updatePayload
      ), integration.ROWID);
      if (result.skipped) {
        return recordSkippedUpdate(catalystApp, integration, zohoLeadId, existingMapping, result, requestReference);
      }
    } else {
      result = await withCrmApiLimit(integration.crm_type, () => adapter.createLead(
        catalystApp,
        integration,
        payload,
        {
          idempotencyKey: zohoLeadId,
          idempotencyField: enquiryIdFieldMapping?.target_field,
        }
      ), integration.ROWID);
      if (!result.externalLeadId) {
        const responseShape = summarizeResponseShape(result.raw).join(', ').slice(0, 300) || 'empty/unreadable body';
        const acknowledgementError = new Error(
          `Dealer accepted the request (HTTP ${result.httpStatus ?? 'unknown'}) but returned no recognized record-ID field (response fields seen: ${responseShape})`
        );
        acknowledgementError.code = 'DEALER_ACK_MISSING_ID';
        // Dealer Studio's create response is not documented yet (its adapter reads
        // the id provisionally), so an unreadable answer is held, not re-created.
        if (['FUSION_SD', 'DEALER_STUDIO', 'AUTOPLAY', 'INDIQATOR', 'STAR_AUTO', 'DIGITAL_DEALER'].includes(integration.crm_type)) {
          return recordUnresolvedAcknowledgement(catalystApp, integration, leadRow, existingMapping, {
            payload, result, acknowledgementError, requestReference, attemptStartedAt,
          });
        }
        throw acknowledgementError;
      }
    }

    const wasRecovery = Boolean(
      existingMapping && ['FAILED', 'FAILED_CRITICAL', 'RETRY_EXHAUSTED'].includes(existingMapping.sync_status)
    );
    const failureStartedAt = pathPolicy.parseTimestamp(existingMapping?.failure_streak_started_at);
    const previousAttempts = Number(existingMapping?.retry_count || 0);
    const externalLeadId = result.externalLeadId || existingMapping?.external_crm_lead_id;
    const mappingTable = catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE);
    const mappingUpdate = {
      dealer_code: integration.dealer_code,
      zoho_lead_id: zohoLeadId,
      external_crm_lead_id: externalLeadId,
      integration_id: integration.ROWID,
      sync_status: 'SYNCED',
      last_synced_at: toCatalystDateTime(),
      last_sync_direction: 'ZOHO_TO_EXTERNAL_CRM',
      last_sync_source_hash: outboundFingerprint,
      retry_count: '0',
      last_attempted_at: toCatalystDateTime(attemptStartedAt),
      last_error: '',
    };

    let mappingRowId = existingMapping?.ROWID;
    if (existingMapping) {
      await mappingTable.updateRow({ ROWID: existingMapping.ROWID, ...mappingUpdate });
    } else {
      mappingRowId = (await mappingTable.insertRow(mappingUpdate))?.ROWID;
    }
    // The dealer's SLA clock starts when the lead is first delivered
    // (Batch 7, SLA_DEALER_ACTION_CLOCK). Updates and retries leave it.
    if (operation === 'CREATE_LEAD') await stampDealerActionClock(catalystApp, mappingRowId);
    // FUSION_CHANGES_ONLY_PATCH (Batch 10): keep the full payload just sent,
    // so the next update can send only what changed. Never fails the sync.
    if (sentPayloadSnapshot.usesChangesOnlyPatch(integration)) {
      await sentPayloadSnapshot.store(catalystApp, mappingRowId, payload);
    }

    // Happy 1 is complete only after MG records the dealer acknowledgement.
    // Persist the dealer mapping first so a write-back failure can retry as
    // an UPDATE and can never create a second dealer record.
    const needsAcknowledgementWriteback =
      operation === 'CREATE_LEAD' || existingMapping?.last_error === 'ZOHO_ACK_UPDATE_FAILED';
    if (needsAcknowledgementWriteback) {
      try {
        const acknowledgement = deliveryAcknowledgementFields(integration, leadRow);
        await oemCrmService.updateOemLead(zohoLeadId, acknowledgement);
        if (leadRow.ROWID) {
          await catalystApp.datastore().table(LEADS_TABLE).updateRow({
            ROWID: leadRow.ROWID,
            ...acknowledgedLeadFields(acknowledgement),
            last_synced_at: toCatalystDateTime(),
          });
        }
      } catch (ackErr) {
        ackErr.code = 'ZOHO_ACK_UPDATE_FAILED';
        throw ackErr;
      }
      await stampOemDealerIds(zohoLeadId, externalLeadId, leadRow.ROWID);
    }

    await setLeadSyncState(catalystApp, leadRow, 'SYNCED');

    // dealer_crm_record_id mirrors the SAME value as external_crm_lead_id
    // above (the dealer CRM's actual Record ID, returned by adapter.createLead()
    // and never generated/hardcoded here) onto the leads row, so the UI can
    // show it without joining lead_integrations. Set once, the first time
    // this lead is successfully delivered to the dealer, and never
    // overwritten afterwards, so it stays a stable "the dealer received
    // this, and here is their record ID" marker across later Happy 5 updates
    // rather than changing on every sync.
    if (leadRow.ROWID && !leadRow.dealer_crm_record_id && externalLeadId) {
      try {
        await catalystApp.datastore().table(LEADS_TABLE).updateRow({
          ROWID: leadRow.ROWID,
          dealer_crm_record_id: externalLeadId,
        });
      } catch (err) {
        logger.error(
          'crmIntegrationService',
          `Failed to stamp dealer_crm_record_id onto lead ${leadRow.crm_record_id}`,
          err
        );
      }
    }

    await catalystApp.datastore().table(DEALER_INTEGRATIONS_TABLE).updateRow({
      ROWID: integration.ROWID,
      last_sync_at: toCatalystDateTime(),
      status: 'ACTIVE',
    });

    const scenarioCode = wasRecovery ? 'Happy 4' : operation === 'CREATE_LEAD' ? 'Happy 1' : 'Happy 5';
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'ZOHO_TO_EXTERNAL_CRM',
      operation,
      zoho_lead_id: zohoLeadId,
      external_lead_id: externalLeadId,
      status: 'SUCCESS',
      http_status: result.httpStatus,
      request_reference: requestReference,
      // result.dealerResponse: what the dealer did with an update, e.g. Fusion
      // parked it for a person to accept or ignored unmapped fields.
      field_changes: JSON.stringify([{
        field: 'delivery_timing',
        sent_at: attemptStartedAt.toISOString(),
        acknowledged_at: new Date().toISOString(),
        duration_ms: Date.now() - attemptStartedAt.getTime(),
      }, ...(result.dealerResponse ? [{ field: 'dealer_response', ...result.dealerResponse }] : [])]),
    }, { scenarioCode });

    // A recovery that CREATED the dealer record is also the enquiry's
    // first successful routing, so MG asked for it to read
    // Unhappy 1 → Happy 4 → Happy 1 on the timeline: Happy 4 records the
    // recovery, Happy 1 records that the enquiry now exists at the dealer
    // and was acknowledged. Written after Happy 4, so the lead's current
    // path becomes Happy 1 while the failure and recovery stay in its
    // history. Recoveries of an UPDATE (record already at the dealer)
    // stay Happy 4 only.
    if (wasRecovery && operation === 'CREATE_LEAD') {
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'ZOHO_TO_EXTERNAL_CRM',
        operation,
        zoho_lead_id: zohoLeadId,
        external_lead_id: externalLeadId,
        status: 'SUCCESS',
        http_status: result.httpStatus,
        request_reference: requestReference,
      }, { scenarioCode: 'Happy 1' });
    }

    if (wasRecovery) {
      const durationMinutes = failureStartedAt
        ? Math.max(0, Math.round((Date.now() - failureStartedAt.getTime()) / 60000))
        : null;
      await integrationAlertService.notifyRecovery(catalystApp, {
        dealerCode: integration.dealer_code,
        leadId: zohoLeadId,
        customerName: leadRow.customer_name,
        durationMinutes,
        attemptCount: previousAttempts + 1,
      });
    }

    return { ok: true, externalLeadId, scenarioCode, recovered: wasRecovery };
  } catch (err) {
    const isInvalidLead = err.code === 'FIELD_MAPPING_INVALID';
    const isInvalidConfiguration = [
      'STATUS_MAPPING_NOT_FOUND',
      'STATUS_MAPPING_INVALID_TARGET',
      'STATUS_MAPPING_AMBIGUOUS',
      'INVALID_CRM_CONFIGURATION',
    ].includes(err.code);
    const isNonRetryableMappingError = isInvalidLead || isInvalidConfiguration;
    // DEALER_ACK_MISSING_ID (dealer accepted the create but returned no
    // record ID) used to be excluded here. That left a brand-new lead
    // with NO lead_integrations row at all on its first occurrence (this
    // is the only place that ever creates one on failure), making it
    // invisible to outboundRetryScheduler.js forever, and on a repeat
    // occurrence left retry_count/next_retry_at/failure_streak_started_at
    // frozen — no backoff, and the Unhappy 3 escalation window could
    // never trip. Treated like any other retryable failure now, exactly
    // as ZOHO_ACK_UPDATE_FAILED already is below.
    let escalation = { escalate: false, firstFailure: true, newEscalation: false };
    if (!isNonRetryableMappingError) {
      try {
        escalation = await recordOutboundFailureAndCheckEscalation(
          catalystApp,
          integration,
          zohoLeadId,
          err
        );
      } catch (trackingErr) {
        logger.error('crmIntegrationService', `Failure tracking errored for lead ${zohoLeadId}`, trackingErr);
      }
    }

    let scenarioCode = 'Unhappy 1';
    if (isInvalidLead) scenarioCode = 'Unhappy 2';
    if (isInvalidConfiguration) scenarioCode = 'Unhappy 5';
    if (err.code === 'ZOHO_ACK_UPDATE_FAILED') scenarioCode = 'Unhappy 4';
    if (err.code === 'DEALER_ACK_MISSING_ID') scenarioCode = 'Unhappy 11';
    if (escalation.escalate) scenarioCode = 'Unhappy 3';
    err.scenarioCode = scenarioCode;

    if (escalation.escalate) {
      try {
        if (leadRow.ROWID) {
          await catalystApp.datastore().table(LEADS_TABLE).updateRow({
            ROWID: leadRow.ROWID,
            lead_status: DEALER_UNAVAILABLE_LEAD_STATUS,
            sync_status: escalation.stopped ? 'RETRY_EXHAUSTED' : 'FAILED_CRITICAL',
          });
        }
        await oemCrmService.updateOemLead(zohoLeadId, { Lead_Status: DEALER_UNAVAILABLE_LEAD_STATUS });
      } catch (statusErr) {
        logger.error('crmIntegrationService', `Failed to set dealer-unavailable status for ${zohoLeadId}`, statusErr);
      }
    }

    if (isInvalidLead) {
      await setLeadSyncState(catalystApp, leadRow, 'VALIDATION_HOLD');
      if (existingMapping) await markMappingHeld(catalystApp, existingMapping.ROWID, 'LEAD_VALIDATION_FAILED');
    } else if (isInvalidConfiguration) {
      await setLeadSyncState(catalystApp, leadRow, 'ROUTING_HOLD');
      if (existingMapping) await markMappingHeld(catalystApp, existingMapping.ROWID, err.code);
    } else if (escalation.stopped && !escalation.escalate) {
      await setLeadSyncState(catalystApp, leadRow, 'RETRY_EXHAUSTED');
    } else if (!escalation.escalate) {
      await setLeadSyncState(catalystApp, leadRow, 'DELIVERY_FAILED');
    }

    // Every other code keeps the existing plain-code convention (other
    // logic and dashboards rely on error_message/last_error being a
    // short, stable value) — DEALER_ACK_MISSING_ID is the one exception,
    // since err.message carries the PII-safe response-shape diagnostic
    // built above, which is exactly what an operator needs to see here.
    // An authentication failure also carries the dealer's own words (for example
    // "API key not authorised for this dealership"), so the activity log says why.
    const dealerAuthDetail = err.code === 'AUTHENTICATION_FAILED'
      ? [err.response?.status && `HTTP ${err.response.status}`, err.vendor?.detail || err.vendor?.title].filter(Boolean).join(' - ')
      : '';
    const reason = (
      err.code === 'DEALER_ACK_MISSING_ID' && err.message
        ? `${err.code}: ${err.message}`
        : dealerAuthDetail
          ? `${err.code}: ${dealerAuthDetail}`
          : (err.code || err.message || 'EXTERNAL_CRM_ERROR')
    ).slice(0, 500);
    // The Unhappy 3 critical alert must carry the whole outage picture,
    // not just this one lead: dealer, failure start, duration, affected
    // lead count and IDs, retry count and last API error. Only the alert
    // text is enriched; the log row keeps the plain error code.
    let alertReason = reason;
    if (escalation.newEscalation) {
      alertReason = await describeEscalation(catalystApp, integration, escalation, err, reason);
    }
    // err.vendor is the adapter's safe copy of the dealer's error (status,
    // problem type/title/detail/instance, Retry-After); see fusionSdAdapter.
    const failureDetails = [
      ...(attemptStartedAt ? [{
        field: 'delivery_timing',
        sent_at: attemptStartedAt.toISOString(),
        failed_at: new Date().toISOString(),
        duration_ms: Date.now() - attemptStartedAt.getTime(),
      }] : []),
      ...(err.vendor ? [{ field: 'dealer_error', ...err.vendor }] : []),
      // Classified retry policy only: the failure's class and what happens next.
      ...(getOutboundRetryConfig().classified && escalation.errorClass ? [{
        field: 'retry',
        class: escalation.errorClass,
        attempt: escalation.retryCount,
        ...(escalation.stopped
          ? { stopped: escalation.stopped }
          : { next_retry_at: escalation.nextRetryAt.toISOString() }),
      }] : []),
    ];
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'ZOHO_TO_EXTERNAL_CRM',
      operation,
      zoho_lead_id: zohoLeadId,
      external_lead_id: existingMapping?.external_crm_lead_id,
      status: 'FAILED',
      http_status: err.response?.status,
      error_message: reason,
      request_reference: requestReference,
      field_changes: failureDetails.length ? JSON.stringify(failureDetails) : undefined,
    }, {
      scenarioCode,
      // An acknowledgement write-back failure re-marks the mapping SYNCED on
      // every attempt (the dealer record exists), so each retry looked like
      // a first failure and re-alerted. Alert it once per lead.
      notify: err.code === 'ZOHO_ACK_UPDATE_FAILED'
        ? existingMapping?.last_error !== 'ZOHO_ACK_UPDATE_FAILED'
        : (escalation.firstFailure || escalation.newEscalation || isNonRetryableMappingError),
      leadRow,
      reason: alertReason,
    });

    // A 401/403 on one lead's delivery no longer flips the dealer to ERROR ("Not
    // Connected"): it can be that lead's own dealership/location authorisation, and
    // the dealer's real reason is kept on the failure (activity log and lead timeline).
    // Only an explicit Test connection changes the connection status.

    logger.error('crmIntegrationService', `syncLeadToExternalCrm failed for dealer ${integration.dealer_code}`, err);
    throw err;
  }
}

async function testConnection(catalystApp, integration) {
  const adapter = crmAdapterFactory.getAdapter(integration.crm_type);
  const result = await withCrmApiLimit(integration.crm_type, () => adapter.testConnection(catalystApp, integration), integration.ROWID);

  await catalystApp.datastore().table(DEALER_INTEGRATIONS_TABLE).updateRow({
    ROWID: integration.ROWID,
    last_tested_at: toCatalystDateTime(),
    status: result.ok ? 'CONNECTED' : 'ERROR',
  });

  await writeLog(catalystApp, {
    integration_id: integration.ROWID,
    dealer_code: integration.dealer_code,
    direction: 'ZOHO_TO_EXTERNAL_CRM',
    operation: 'TEST_CONNECTION',
    status: result.ok ? 'SUCCESS' : 'FAILED',
    http_status: result.httpStatus,
  });

  return result;
}

async function getLeadActivityTimeline(catalystApp, crmRecordId) {
  // Read in full, in ordered pages: a bare SELECT silently stops at 300 rows,
  // which would cut off the newest events of a lead that was retried many times.
  const rows = await dashboardStats.selectEveryRow(
    catalystApp,
    INTEGRATION_LOGS_TABLE,
    `WHERE zoho_lead_id = '${safeQuoteForZcql(crmRecordId)}'`,
    'ORDER BY CREATEDTIME ASC, ROWID ASC'
  );
  return rows.map((log) => ({ ...log, created_at: log.CREATEDTIME }));
}

module.exports = {
  findDealerByCode,
  getIntegrationByDealerCode,
  getIntegrationsByDealerCode,
  getFieldMappings,
  getStatusMappings,
  processResolvedInboundLead, // activityFollowUpBackfillService
  buildOutboundPayload,
  syncLeadToExternalCrm,
  isBeforeDealerStudioCutoff,
  isDealerPushPaused,
  dealerPushFloor,
  newLeadSkipReason,
  deliveryAcknowledgementFields,
  PENDING_ENQUIRY_OUTCOME,
  isEmptyEnquiryOutcome,
  connectedCrmLabel,
  leadActivityDateFields,
  linkUnresolvedLead,
  replayStoppedLead,
  processInboundWebhook,
  replayInboundLead,
  replayInboundLeadFromStoredEvent,
  canReplayFromStoredEvents,
  checkAndRecordWebhookEvent,
  markWebhookEventStatus,
  testConnection,
  getLeadActivityTimeline,
  recordScenario,
  RETRY_INTERVAL_MINUTES, // read by outboundRetryScheduler.js for logging only
  _test: {
    buildOutboundPayload,
    classifyLogScenario,
    toZohoApiFields,
    validateIntegrationConfiguration,
    extractAffectedFieldNames,
    processResolvedInboundLead,
    summarizeResponseShape,
    setDealerStudioClaimRetryDelays,
  },
};
