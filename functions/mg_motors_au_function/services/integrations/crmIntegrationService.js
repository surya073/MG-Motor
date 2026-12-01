'use strict';

const crypto = require('crypto');
const logger = require('../../utils/logger');
const { toCatalystDateTime } = require('../../utils/dateFormat');
const crmAdapterFactory = require('./crmAdapterFactory');
const leadMappingService = require('./leadMappingService');
const leadFingerprintService = require('./leadFingerprintService');
const pathPolicy = require('./pathPolicyService');
const integrationAlertService = require('./integrationAlertService');
const { notifyAdmins } = require('../notificationService');
const { buildLeadChangeNotification } = require('../leadChangeNotificationService');
const oemCrmService = require('../zohoCrmService');
const { oemReferenceFields } = require('./oemReferenceFields');
const { parseProjectDateTime, parseUtcDateTime: parseUtcDate } = require('../../utils/projectTime');
const outboundSyncClaimService = require('./outboundSyncClaimService');
const dashboardStats = require('../dashboardStatsService');
const { withCrmApiLimit } = require('./crmApiConcurrencyLimiter');
const { classifyDealerError, isRetryableClass } = require('./dealerErrorClassifier');
const {
  getOutboundRetryConfig, isFusionInboundV2Enabled, isInboundEventStoreEnabled, isSlaDealerActionClockEnabled,
  isKeepOutboundRetryOnInboundEnabled, isDealerStudioNewLeadsOnly, isFusionSdNewLeadsOnly, isAutoPlayNewLeadsOnly,
  isInboundStaleEventGuardEnabled, getFusionInboundEditFields, isDealerStudioActivityFollowUpEnabled,
} = require('../../config/env');
const dealerActivityFollowUp = require('./dealerActivityFollowUp');
const integrationAuthService = require('./integrationAuthService');
const { translateFusionWebhook } = require('./adapters/fusionSdInbound');
const { TEST_DRIVE_AT, TEST_DRIVE_COMPLETED } = require('./adapters/testDriveDate');
const {
  translateDealerStudioWebhook, mayApplyTestDriveOutcome, dropFormattingOnlyChanges, isOurProvider,
  RETAIL_ORDER_OUTCOME: DEALER_STUDIO_SALE_OUTCOME, DEFAULT_OUTCOME_TARGET: DEALER_STUDIO_OUTCOME_TARGET,
} = require('./adapters/dealerStudioInbound');
const { applyDealerStudioPayloadRules } = require('./adapters/dealerStudioPayload');
const { applyAutoPlayPayloadRules, campaignFor: autoPlayCampaignFor } = require('./adapters/autoPlayPayload');
const { cachedForRun } = require('./mappingRunCache');
const sentPayloadSnapshot = require('./sentPayloadSnapshot');
const dealerStatusService = require('./dealerStatusService');
const leadActivityService = require('./leadActivityService');

const DEALERS_TABLE = 'dealers';
const DEALER_INTEGRATIONS_TABLE = 'dealer_integrations';
const FIELD_MAPPINGS_TABLE = 'integration_field_mappings';
const STATUS_MAPPINGS_TABLE = 'integration_status_mappings';
const LEAD_INTEGRATIONS_TABLE = 'lead_integrations';
const INTEGRATION_LOGS_TABLE = 'integration_logs';
const WEBHOOK_EVENTS_TABLE = 'webhook_events';
const LEADS_TABLE = 'leads';

const CONSENT_MISMATCH_ERROR_CODE = 'CONSENT_MISMATCH';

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
const UNHAPPY_3_MESSAGE =
  'The dealer integration failure has remained unresolved for more than 24 hours. The affected enquiry has been routed for critical escalation and manual follow-up.';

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
 * Orchestration layer. Does not know HTTP specifics of any CRM (adapter's
 * job) or Zoho API specifics (zohoCrmService's job).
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

function safeQuoteForZcql(value) {
  // Defensive escaping for values interpolated into ZCQL string literals
  // below (dealer codes / lead ids are expected to be simple codes, but
  // this guards against a stray apostrophe breaking the query or,
  // worse, enabling injection).
  return String(value).replace(/'/g, "''");
}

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




const FUSION_LOST_STATUSES = new Set(['lost', 'prospect lost']);

/**
 * Fusion SD only (audit H1, FUSION_REMEDIATION_PLAN.md Batch 4):
 * - a boolean field goes out as true or false; an unknown or unreadable
 *   value is left out, which Fusion records as "unstated", never as false;
 * - a create leaves out optional fields that are empty (an update still
 *   sends them: clearing a value is Batch 10's change);
 * - lostReason goes out only with a lost status, which is the only time
 *   Fusion applies it, and only when it has a value.
 */
function applyFusionPayloadRules(payload, fieldMappings, operation) {
  fieldMappings
    .filter((mapping) => mapping.data_type === 'boolean' && Object.hasOwn(payload, mapping.target_field))
    .forEach((mapping) => {
      const value = leadMappingService.parseTriState(payload[mapping.target_field]);
      if (value === undefined) delete payload[mapping.target_field];
      else payload[mapping.target_field] = value;
    });

  if (operation === 'CREATE_LEAD') {
    Object.keys(payload).forEach((key) => {
      const value = payload[key];
      if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
        delete payload[key];
      }
    });
  }

  if (Object.hasOwn(payload, 'lostReason')) {
    const statusField = fieldMappings.find((mapping) => mapping.source_field === 'lead_status')?.target_field;
    const fusionStatus = statusField ? pathPolicy.normalizeStatus(payload[statusField]) : '';
    if (!FUSION_LOST_STATUSES.has(fusionStatus) || !String(payload.lostReason ?? '').trim()) {
      delete payload.lostReason;
    }
  }
  return payload;
}

function buildOutboundPayload(leadRow, fieldMappings, statusMappings, { crmType, operation } = {}) {
  // lead_status must be transformed exactly once, into the target field
  // selected by the admin. The previous implementation first copied the
  // raw value through the field map and then wrote the translated value to
  // a hard-coded `status` key, producing two contradictory fields.
  const normalizedLead = {
    ...leadRow,
    // The workbook calls this Inquiry ID. Some existing MG rows only
    // have Zoho's immutable record id, which is still a safe idempotency
    // key and must not make an otherwise valid enquiry disappear.
    enquiry_id: leadRow.enquiry_id || leadRow.crm_record_id,
    // Computed sources a field mapping may use (enquiry_channel,
    // lead_origin); unused unless a mapping names them.
    ...leadMappingService.deriveSourceFields(leadRow),
  };
  const payload = leadMappingService.mapZohoLeadToExternal(
    normalizedLead,
    fieldMappings,
    { excludeSourceFields: ['lead_status'] }
  );
  const statusFieldMapping = fieldMappings.find((mapping) => mapping.source_field === 'lead_status');
  // Update Pending, Dealer Unavailable and Unattended Alert are MG-only
  // workflow states. The approved register gives them no dealer value, so
  // inventing one would either fail the dealer picklist or falsely imply a
  // dealer action. The configured status field is still required so inbound
  // dealer lifecycle values can be identified and translated. A status mapped
  // only dealer -> MG (inbound-only) has no dealer value either.
  if (
    leadRow.lead_status &&
    statusFieldMapping &&
    !pathPolicy.isMgOnlyStatusFor(leadRow.lead_status, crmType) &&
    !leadMappingService.isInboundOnlyStatus(leadRow.lead_status, statusMappings)
  ) {
    payload[statusFieldMapping.target_field] = leadMappingService.mapStatus(
      leadRow.lead_status,
      statusMappings,
      'ZOHO_TO_EXTERNAL'
    );
  }

  // Lead outcome (CRM fields for Exchange, Fusion SD Map, 28 Oct 2026): an
  // order outcome is Won at Fusion and a Lost outcome is Lost, whatever the
  // lead's status maps to. Test Drive and Outcome Pending leave the status.
  const outcomeStatus = crmType === 'FUSION_SD' && FUSION_OUTCOME_STATUS[String(leadRow.enquiry_outcome || '').trim().toLowerCase()];
  if (outcomeStatus && statusFieldMapping) payload[statusFieldMapping.target_field] = outcomeStatus;

  if (crmType === 'FUSION_SD') applyFusionPayloadRules(payload, fieldMappings, operation);
  if (crmType === 'DEALER_STUDIO') return applyDealerStudioPayloadRules(payload, normalizedLead, fieldMappings);
  if (crmType === 'AUTOPLAY') return applyAutoPlayPayloadRules(payload, normalizedLead, fieldMappings);
  return payload;
}

// MG's labels and stored values (Retail Order = Purchase, On-Sold Demo =
// On-Sold; MG Leads.Enquiry_Outcome, 28 Oct 2026).
const FUSION_OUTCOME_STATUS = Object.freeze({
  'retail order': 'Won',
  purchase: 'Won',
  'fleet order': 'Won',
  'on-sold demo': 'Won',
  'on-sold': 'Won',
  lost: 'Lost',
});

function validateIntegrationConfiguration(integration, fieldMappings, statusMappings, leadStatus) {
  const missingConfig = [];
  if (!integration?.base_url) missingConfig.push('base_url');
  if (!integration?.create_lead_endpoint) missingConfig.push('create_lead_endpoint');
  // Fusion SD and Dealer Studio derive their update path from the create
  // endpoint (the adapters' updatePath), so they never use this field.
  if (!integration?.update_lead_endpoint && !['FUSION_SD', 'DEALER_STUDIO', 'AUTOPLAY'].includes(integration?.crm_type)) {
    missingConfig.push('update_lead_endpoint');
  }
  // AutoPlay: the dealer's AutoPlay dealer and Test Drive campaign ids are sent
  // with every lead (autoPlayAdapter.dealerIds).
  if (integration?.crm_type === 'AUTOPLAY') {
    if (!/^\d+$/.test(String(integration.autoplay_dealer_id ?? '').trim())) missingConfig.push('autoplay_dealer_id');
    if (!/^\d+$/.test(String(integration.autoplay_campaign_id ?? '').trim())) missingConfig.push('autoplay_campaign_id');
  }

  const configuredSources = new Set(
    fieldMappings
      .filter((row) => row.source_field && row.target_field)
      .map((row) => row.source_field)
  );
  leadMappingService.missingDeliveryMappingFields([...configuredSources], integration?.crm_type).forEach((field) => {
    missingConfig.push(`field:${field}`);
  });

  if (
    leadStatus &&
    !pathPolicy.isMgOnlyStatusFor(leadStatus, integration?.crm_type) &&
    !leadMappingService.isInboundOnlyStatus(leadStatus, statusMappings)
  ) {
    try {
      leadMappingService.mapStatus(leadStatus, statusMappings, 'ZOHO_TO_EXTERNAL');
    } catch (_) {
      missingConfig.push(`status:${leadStatus}`);
    }
  }

  return { valid: missingConfig.length === 0, missingConfig };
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

function isEnabled(value) {
  return !(
    value === false || value === 0 ||
    String(value).toLowerCase() === 'false' || String(value) === '0'
  );
}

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
 * When the lead was created at MG, as a Date, or null when unknown.
 * `assigned_date` holds the CRM's real Created_Time, stored in UTC. A row that has
 * none falls back to the row's own CREATEDTIME (project time, in PROJECT_TIMEZONE,
 * with a trailing :ms).
 */
function leadCreatedAt(leadRow) {
  const assigned = parseUtcDate(leadRow?.assigned_date);
  if (assigned) return assigned;
  return parseProjectDateTime(leadRow?.CREATEDTIME);
}

/**
 * When this dealer was connected, as a Date, or null if unknown.
 * `connected_at` (UTC, written by the code) wins when present: it survives a copy of
 * the data to another project, where the row's CREATEDTIME becomes the copy time.
 * Otherwise the row's own CREATEDTIME (project time, in PROJECT_TIMEZONE, with a
 * trailing :ms).
 */
function dealerConnectedAt(integration) {
  const explicit = parseUtcDate(integration?.connected_at);
  if (explicit) return explicit;
  return parseProjectDateTime(integration?.CREATEDTIME);
}

/**
 * Dealer Studio (DEALER_STUDIO_NEW_LEADS_ONLY), Fusion SD (FUSION_SD_NEW_LEADS_ONLY) and AutoPlay
 * (AUTOPLAY_NEW_LEADS_ONLY), all on by default: true for a lead
 * created before this dealer was connected, so a dealer's earlier leads are never
 * pushed, whichever day it is connected. A lead or dealer with no readable date is
 * not blocked.
 */
function isBeforeDealerStudioCutoff(integration, leadRow, enabled) {
  const type = integration?.crm_type;
  const newLeadsOnly = { DEALER_STUDIO: isDealerStudioNewLeadsOnly, FUSION_SD: isFusionSdNewLeadsOnly, AUTOPLAY: isAutoPlayNewLeadsOnly }[type];
  if (!newLeadsOnly) return false;
  const on = enabled === undefined ? newLeadsOnly() : enabled;
  if (!on) return false;
  const connectedAt = dealerConnectedAt(integration);
  const created = leadCreatedAt(leadRow);
  return connectedAt !== null && created !== null && created < connectedAt;
}

/**
 * The per-dealer "push leads" switch (dealer_integrations.push_enabled). A row with
 * no value is ON, so a dealer that was never switched off behaves as before.
 */
function isDealerPushPaused(integration) {
  return !isEnabled(integration?.push_enabled);
}

/**
 * When the push was last resumed with "skip the queued leads"
 * (dealer_integrations.push_from_at, UTC): leads created before it are not sent.
 */
function dealerPushFrom(integration) {
  const value = String(integration?.push_from_at || '').trim();
  if (!value) return null;
  const parsed = new Date(`${value.replace(' ', 'T').slice(0, 19)}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The earliest creation time of a lead that may still be waiting for this dealer:
 * the later of the dealer's connect time and its last "skip the queued leads".
 */
function dealerPushFloor(integration) {
  const times = [dealerConnectedAt(integration), dealerPushFrom(integration)].filter(Boolean);
  return times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
}

/**
 * Why a lead that is not yet in the dealer CRM must not be created there now, or
 * null. DEALER_PUSH_PAUSED: the dealer's switch is off. Before-cutoff reasons: it
 * was created before the dealer connected, or before the last resume that skipped
 * the queue. AUTOPLAY_NO_CAMPAIGN: AutoPlay has no campaign for its enquiry type.
 */
function newLeadSkipReason(integration, leadRow) {
  if (isDealerPushPaused(integration)) return 'DEALER_PUSH_PAUSED';
  if (isBeforeDealerStudioCutoff(integration, leadRow)) return 'DEALER_STUDIO_BEFORE_CUTOFF';
  // AutoPlay takes leads only for the campaigns it has given us (Book a Test
  // Drive so far; MG, 26 Nov 2026). Any other enquiry type is not created there.
  if (integration?.crm_type === 'AUTOPLAY' && !autoPlayCampaignFor(leadRow)) return 'AUTOPLAY_NO_CAMPAIGN';
  const from = dealerPushFrom(integration);
  const created = leadCreatedAt(leadRow);
  if (from && created && created < from) return 'BEFORE_PUSH_RESUME';
  return null;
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

// What MG records when a dealer has accepted the lead (Happy 1): the dealer
// acknowledgement, and MG's "Lead Exchanged" checkbox (MG, 28 Oct 2026).
// Connected_CRM (MG Leads Exchange Activity) names the dealer's CRM provider.
const { connectedCrmLabel } = require('./connectedCrmLabel');

// A delivered lead with no outcome yet shows "Outcome Pending" in MG (1 Dec 2026).
// MG's Enquiry_Outcome picklist stores that label as "No Outcome" (read from MG's
// live field metadata). An outcome MG or the dealer already set is never replaced;
// "-None-" and the "(required)" placeholder count as no outcome. A later dealer
// outcome (Test Drive, Retail Order, Lost) still replaces it: "no outcome" is in
// OPEN_ENQUIRY_OUTCOMES and in the Dealer Studio test-drive open set.
const PENDING_ENQUIRY_OUTCOME = 'No Outcome';
const EMPTY_ENQUIRY_OUTCOMES = new Set(['', '-none-', '(required)']);

function isEmptyEnquiryOutcome(value) {
  return EMPTY_ENQUIRY_OUTCOMES.has(String(value ?? '').trim().toLowerCase());
}

/**
 * The fields written to MG's lead when it is delivered to the dealer. With the
 * lead (`leadRow`), an empty Enquiry_Outcome is set to Outcome Pending; without
 * it the outcome is left alone.
 */
function deliveryAcknowledgementFields(integration, leadRow) {
  const connectedCrm = connectedCrmLabel(integration);
  return {
    Lead_Status: 'Not Contacted',
    Lead_Exchanged: true,
    ...(connectedCrm ? { Connected_CRM: connectedCrm } : {}),
    ...(leadRow && isEmptyEnquiryOutcome(leadRow.enquiry_outcome) ? { Enquiry_Outcome: PENDING_ENQUIRY_OUTCOME } : {}),
  };
}

// The same write mirrored onto the local leads row, so MG's next sync sees no
// change and does not send the dealer an update for our own write-back.
function acknowledgedLeadFields(acknowledgement) {
  return {
    lead_status: acknowledgement.Lead_Status,
    ...(acknowledgement.Enquiry_Outcome ? { enquiry_outcome: acknowledgement.Enquiry_Outcome } : {}),
  };
}

// MG's Leads module also holds the dealer's own lead id (Dealer_CRM_ID) and this
// middleware's lead id (Middleware_ID, the ROWID of the lead in the leads table),
// so MG staff can find the same lead on both sides (field names: oemReferenceFields.js).
// Best effort and written apart from the acknowledgement: if MG's field names are
// wrong or the write fails, delivery and the "Lead Exchanged" write-back still stand.
async function stampOemDealerIds(zohoLeadId, externalLeadId, leadRowId) {
  const fields = oemReferenceFields({ dealerCrmId: externalLeadId, middlewareId: leadRowId });
  if (Object.keys(fields).length === 0) return;
  try {
    await oemCrmService.updateOemLead(zohoLeadId, fields);
  } catch (err) {
    logger.error('crmIntegrationService', `Could not write Dealer_CRM_ID / Middleware_ID to MG lead ${zohoLeadId}`, err);
  }
}

// MG's date fields are plain dates; the dealers and MG operate on Australian time.
function mgToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(now);
}

/**
 * Leads Exchange Activity dates, stamped when a dealer's update is applied to MG:
 *  - First_Action_Date: the first real dealer action, a status move or an
 *    enquiry outcome (see isFirstActionUpdate); a plain field edit is not one;
 *  - Test_Drive_Date: when the Enquiry Outcome becomes Test Drive, dated when the
 *    dealer's test drive happened if the webhook said (testDriveAt), else the event day;
 *  - Sold_Date (Closed Date): when the outcome becomes a closing one (see CLOSED_OUTCOMES).
 * Each is written once: skipped if MG already holds a value. Best effort: if MG's
 * record cannot be read, nothing is stamped and the dealer update still applies.
 */
// Closed Date (Sold_Date): the outcome becomes retail (Purchase), on-sold demo, fleet,
// lost or outcome not required; a Lost Lead status closes the lead too.
const CLOSED_OUTCOMES = new Set(['purchase', 'retail order', 'on-sold', 'on-sold demo', 'fleet order', 'lost', 'outcome not required']);

// An outcome that is still open records no action (MG Leads.Enquiry_Outcome).
const OPEN_ENQUIRY_OUTCOMES = new Set(['', '-none-', '(required)', 'outcome pending', 'no outcome']);

// First Action Date marks a real dealer action on the lead (MG weekly check-in,
// Nov 2026): a status move such as Contacted, Follow-up or Lost, or an enquiry
// outcome such as Test Drive or Purchase. A plain field edit, such as fixing a
// name, phone number or model, is not an action. Neither is a status that still
// means waiting for the dealer (Not Contacted, Update Pending) or an MG-only one.
function isFirstActionUpdate(internalUpdate) {
  const update = internalUpdate || {};
  const status = String(update.lead_status ?? '').trim();
  const statusAction = status !== ''
    && status.toLowerCase() !== '-none-'
    && !pathPolicy.isWaitingForDealerActionStatus(status)
    && !pathPolicy.isOemOnlyStatus(status);
  const outcomeAction = !OPEN_ENQUIRY_OUTCOMES.has(String(update.enquiry_outcome ?? '').trim().toLowerCase());
  return statusAction || outcomeAction;
}

// MG's Test Drive Date: the day (in Australian time) the dealer's test drive
// happened, when the webhook carried it and it is not in the future; else null.
function testDriveDay(testDriveAt, now) {
  if (!(testDriveAt instanceof Date) || Number.isNaN(testDriveAt.getTime())) return null;
  if (testDriveAt.getTime() > now.getTime() + 24 * 60 * 60 * 1000) return null;
  return mgToday(testDriveAt);
}

/**
 * Dealer Studio re-posts the whole cluster, so a Completed test drive keeps arriving
 * after the lead became an order (or Lost), when nothing else in the post changes MG.
 * MG's Test Drive Date is then filled on its own, once, when it is still empty and
 * the drive says when it happened (a re-post's own time is not the drive's day).
 * Returns null when there is nothing to write. Never fails the webhook.
 */
async function stampTestDriveDateOnly(catalystApp, {
  integration, mapping, externalLeadId, externalRecord, existingLeadRow, requestReference, zohoCrmService,
}) {
  if (integration.crm_type !== 'DEALER_STUDIO' || externalRecord?.[TEST_DRIVE_COMPLETED] !== true) return null;
  // An open outcome would have taken Test Drive itself (and its date) on the normal path.
  if (OPEN_ENQUIRY_OUTCOMES.has(String(existingLeadRow?.enquiry_outcome ?? '').trim().toLowerCase())) return null;
  const driveDay = testDriveDay(pathPolicy.parseTimestamp(externalRecord[TEST_DRIVE_AT]), new Date());
  if (!driveDay) return null;
  try {
    const [record] = await zohoCrmService.fetchOemLeadsByIds([mapping.zoho_lead_id]);
    if (!record || record.Test_Drive_Date) return null;
    await zohoCrmService.updateOemLead(mapping.zoho_lead_id, { Test_Drive_Date: driveDay });
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'SUCCESS',
      request_reference: requestReference,
      field_changes: JSON.stringify([testDriveDateChange(driveDay)]),
    }, { scenarioCode: 'Happy 5', leadRow: existingLeadRow });
    return { ok: true, reason: 'TEST_DRIVE_DATE_UPDATED', zohoLeadId: mapping.zoho_lead_id };
  } catch (err) {
    logger.error('crmIntegrationService', `Could not fill the Test Drive Date for lead ${mapping.zoho_lead_id}`, err);
    return null;
  }
}

// The lead timeline entry for a Test Drive Date the dealer's test drive filled in.
function testDriveDateChange(day) {
  return { field: 'test_drive_date', from: '', to: day, source: 'DEALER_STUDIO_TEST_DRIVE' };
}

async function leadActivityDateFields(crmService, zohoLeadId, internalUpdate, now = new Date(), { testDriveAt = null, firstActionAt = null, testDriveCompleted = false } = {}) {
  const firstAction = isFirstActionUpdate(internalUpdate);
  const outcome = String(internalUpdate?.enquiry_outcome || '').trim().toLowerCase();
  // A Dealer Studio post with a Completed test drive dates it even when its outcome
  // is a sale (Retail Order) or the drive's outcome could not move MG backwards.
  const testDrive = outcome === 'test drive' || testDriveCompleted === true;
  const closed = CLOSED_OUTCOMES.has(outcome) || internalUpdate?.lead_status === 'Lost Lead';
  if (!firstAction && !testDrive && !closed) return {};
  try {
    const [record] = await crmService.fetchOemLeadsByIds([zohoLeadId]);
    if (!record) return {};
    const today = mgToday(now);
    return {
      // A dealer activity dates the first action by when it happened (testDriveDay's
      // rules: a readable time not in the future), else the event day.
      ...(firstAction && !record.First_Action_Date ? { First_Action_Date: testDriveDay(firstActionAt, now) || today } : {}),
      ...(testDrive && !record.Test_Drive_Date ? { Test_Drive_Date: testDriveDay(testDriveAt, now) || today } : {}),
      ...(closed && !record.Sold_Date ? { Sold_Date: today } : {}),
    };
  } catch (err) {
    logger.error('crmIntegrationService', `Could not read activity dates for lead ${zohoLeadId}; not stamped`, err);
    return {};
  }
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
        if (['FUSION_SD', 'DEALER_STUDIO', 'AUTOPLAY'].includes(integration.crm_type)) {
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

/**
 * Internal field name -> Zoho CRM API field name, for the ONE direction
 * that actually touches zohoCrmService.updateOemLead(). This is
 * separate from admin-configurable integration_field_mappings (which
 * maps internal <-> external dealer CRM) — this map is fixed, since our
 * own `leads` table shape and Zoho's OEM_Leads API field names are both
 * fixed by leadSyncService.js / zohoCrmService.js, not admin-configurable.
 */
const INTERNAL_FIELD_TO_ZOHO_API_FIELD = {
  dealer_code: 'Franchise_Code',
  // customer_name is deliberately ABSENT — it is a derived field, not a
  // real one. fetchOemLeads reads First_Name/Last_Name and
  // mapCrmRecordToLeadRow joins them; there is no Customer_Name field on
  // MG's Leads module, so the previous `customer_name: 'Customer_Name'`
  // entry wrote to a field that does not exist and is never read back.
  // toZohoApiFields() splits it into First_Name/Last_Name instead.
  mobile_number: 'Mobile',
  email_address: 'Email',
  vehicle_model: 'Enquiry_Model',
  lead_source: 'Lead_Source',
  lead_status: 'Lead_Status',
  // dealer_remarks is deliberately ABSENT — verified against live CRM
  // field metadata, MG's Leads module has no Dealer_Remarks field. Zoho
  // ignores unknown names on READ but REJECTS them on write, so the old
  // entry turned any dealer remarks update into a hard Unhappy 4.
  // Needs an MG mapping decision ('Description' is the natural home)
  // before it can be re-enabled.
  // enquiry_status is deliberately ABSENT — MG OEM's "Enquiry Status" is
  // Lead_Status, already written via lead_status above.
  nature_of_enquiry: 'Nature_of_enquiry',
  purchase_classification: 'Purchase_Classification',
  enquiry_outcome: 'Enquiry_Outcome',
  lead_department: 'Lead_Department',
  franchise: 'Franchise',
  // enquiry_id is deliberately ABSENT — Enq_ID is an Auto Number (read-only).
  customer_message: 'Message',
  accept_privacy_policy: 'Accept_Privacy_Polic',
  receive_marketing_updates: 'Receive_Offers_Updates',
  postcode: 'Postcode',
  unit_suite: 'Unit_Suite',
  enquiry_model: 'Enquiry_Model',
  enquiry_variant: 'Variant',
  enquiry_powertrain: 'Enquiry_Powertrain',
  chat_transcript: 'Chat_Trascript',
  // dealer_rejected_reason is deliberately ABSENT — the MG OEM Leads module has
  // no Dealer_Rejected_Reason field and Zoho rejects unknown names on write.
};

// Fusion's lost reason and sub-reason (28 Oct 2026), carried on the translated
// record under a key no field mapping can name.
const FUSION_LOST_DETAIL = '__fusionLost';

// Fusion lost reasons (dealer list, e.g. "Bought-Private") onto MG's
// Reason_for_Lost picklist; anything else is Other. Fusion's own wording, with
// the sub-reason, always goes to Reason_For_Loss_Other so nothing is lost.
const FUSION_LOST_REASON_TO_MG = Object.freeze({
  'bought another brand': 'Bought Other Make',
  'bought from another dealer': 'Bought Elsewhere',
  'bought private': 'Bought Elsewhere',
  'trade value': 'Trade-In',
});

// Shared by Fusion SD and Dealer Studio. Dealer Studio's translator supplies the
// MG picklist value (`mgReason`), its own label (`dealerLabel`) and clean text
// (`verbatim`, so a comment's hyphens are not turned into spaces).
function fusionLostReasonFields(lost) {
  if (!lost || !lost.reason) return {};
  const words = lost.verbatim
    ? (value) => String(value).replace(/\s+/g, ' ').trim()
    : (value) => String(value).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const reason = words(lost.reason);
  const fields = {
    Reason_for_Lost: lost.mgReason || FUSION_LOST_REASON_TO_MG[reason.toLowerCase()] || 'Other',
    Reason_For_Loss_Other: `Dealer (${lost.dealerLabel || 'Fusion'}): ${reason}${lost.subReason ? ` / ${words(lost.subReason)}` : ''}`.slice(0, 2000),
  };
  const at = lost.at ? new Date(lost.at) : null;
  if (at && !Number.isNaN(at.getTime())) {
    // The dealer's date (Australia), not UTC.
    fields.Lost_Date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(at);
  }
  return fields;
}

// The lost reason on the lead's timeline / integration log: what Fusion sent
// and what MG received.
function lostReasonChange(lost, mgFields) {
  return {
    field: 'lost_reason',
    to: mgFields.Reason_for_Lost,
    raw_dealer_value: [lost.reason, lost.subReason].filter(Boolean).join(' / '),
    mg_text: mgFields.Reason_For_Loss_Other,
    lost_date: mgFields.Lost_Date || null,
  };
}

function toZohoApiFields(internalFieldsObject) {
  const zohoFields = {};
  Object.entries(internalFieldsObject).forEach(([key, value]) => {
    if (key === 'customer_name') {
      // MG's Leads module stores the name as First_Name + Last_Name.
      // Last_Name is mandatory in Zoho, so a single-token name goes
      // there rather than into First_Name.
      const parts = String(value || '').trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return;
      if (parts.length === 1) {
        zohoFields.Last_Name = parts[0];
      } else {
        zohoFields.First_Name = parts[0];
        zohoFields.Last_Name = parts.slice(1).join(' ');
      }
      return;
    }
    const zohoKey = INTERNAL_FIELD_TO_ZOHO_API_FIELD[key];
    if (zohoKey) zohoFields[zohoKey] = value;
  });
  return zohoFields;
}

/**
 * Internal field names we can actually persist to MG's CRM. Anything
 * outside this set must NOT be written to our local `leads` mirror
 * either: a value that lives locally but not in Zoho makes the next
 * syncLeads() run see a phantom change, which re-pushes to the dealer
 * and restarts the echo loop this release exists to kill.
 */
function isZohoWritableInternalField(key) {
  return key === 'customer_name' || Boolean(INTERNAL_FIELD_TO_ZOHO_API_FIELD[key]);
}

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

/**
 * ============================================================
 * INBOUND: External CRM webhook -> Zoho (via zohoCrmService.updateOemLead)
 * ============================================================
 */
/**
 * ============================================================
 * INBOUND: External CRM webhook -> Zoho (via zohoCrmService.updateOemLead)
 * ============================================================
 * Dispatches to a Zoho-notification-shaped handler when the dealer's
 * own CRM is itself Zoho CRM — that payload shape (`ids` + `affected_fields`,
 * no actual values) is fundamentally different from a generic REST CRM's
 * webhook (flat object with real field values), so it can't share the
 * single-record resolution logic below. Everything AFTER a record is
 * resolved (mapping, status sync, write-back, logging) is identical
 * for both, and lives in processResolvedInboundLead().
 */
/**
 * The dealer lead id and the flat record the shared inbound path maps, from a
 * (non-Zoho) webhook body. Fusion SD posts a flat body keyed by lead_id, and
 * only its status comes back to MG (Batch 5, Q16; FUSION_INBOUND_V2 only).
 * `hasStatus` is false only for a Fusion body without a status.
 */
function resolveInboundRecord(integration, externalPayload, fieldMappings) {
  if (integration.crm_type === 'FUSION_SD' && isFusionInboundV2Enabled()) {
    const translated = translateFusionWebhook(externalPayload, fieldMappings);
    const record = translated.lost
      ? { ...translated.record, [FUSION_LOST_DETAIL]: translated.lost }
      : translated.record;
    return {
      externalLeadId: translated.externalLeadId,
      record,
      hasStatus: Object.prototype.hasOwnProperty.call(translated.record, translated.statusTarget),
      hasFieldEdits: translated.fieldTargets.length > 0,
      hasTestDrive: translated.hasTestDrive === true,
      syntheticMappings: translated.syntheticMappings,
    };
  }
  return { externalLeadId: externalPayload.id || externalPayload.leadId, record: externalPayload, hasStatus: true };
}

// Top-level fields of a Fusion body whose name mentions a status and that
// carry a value, other than the ones the translator reads. Names only: the
// values are never logged.
const READ_FUSION_STATUS_FIELDS = new Set(['status', 'enquiryStatus']);
function unreadFusionStatusFields(body, dealerStatusField) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body).filter((key) => /status/i.test(key)
    && !READ_FUSION_STATUS_FIELDS.has(key) && key !== dealerStatusField
    && typeof body[key] === 'string' && body[key].trim() !== '');
}

/**
 * The ids (of those given) that MG holds a lead mapping for, in this
 * integration. One query; ids are quoted for ZCQL.
 */
async function mappedExternalLeadIds(catalystApp, integration, ids) {
  if (ids.length === 0) return [];
  const list = ids.map((id) => `'${safeQuoteForZcql(id)}'`).join(', ');
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT external_crm_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_crm_lead_id IN (${list}) LIMIT 50`
  );
  const found = new Set(rows.map((row) => String(row[LEAD_INTEGRATIONS_TABLE]?.external_crm_lead_id)));
  return ids.filter((id) => found.has(id));
}

/** MG lead ids (crm_record_id) of the dealer's lead ids that MG has a mapping for. */
async function zohoLeadIdsForExternal(catalystApp, integration, externalIds) {
  if (externalIds.length === 0) return [];
  const list = externalIds.map((id) => `'${safeQuoteForZcql(id)}'`).join(', ');
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT zoho_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_crm_lead_id IN (${list}) LIMIT 50`
  );
  return [...new Set(rows.map((row) => row[LEAD_INTEGRATIONS_TABLE]?.zoho_lead_id).filter(Boolean).map(String))];
}

/**
 * Dealer Studio Lead Cluster Webhook (adapters/dealerStudioInbound.js). The
 * body is the whole cluster and most posts carry no status change, so a post
 * without a status is acknowledged and nothing is held. The status belongs to
 * the cluster, so it is applied to every lead of it that MG sent: matched on
 * `leads[].id`, falling back to the cluster id only when none of those match
 * (a cluster id could coincide with another lead's id, so it is not tried
 * alongside them). With no match at all, the first id goes through the shared
 * path, which reports the missing mapping as it does for any dealer.
 */
/**
 * Reconciliation by provider: Dealer Studio echoes the provider name and the
 * provider_id MG sent (the MG Enquiry ID). When none of the cluster's lead ids
 * is one MG stored, the enquiry id finds the MG lead, and so the Dealer Studio
 * lead id it was mapped to. A provider that is not MG's exchange is ignored.
 */
async function leadIdsByProviderId(catalystApp, integration, provider) {
  if (!provider?.providerId || !isOurProvider(provider)) return [];
  const leadRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT crm_record_id FROM ${LEADS_TABLE} WHERE enquiry_id = '${safeQuoteForZcql(provider.providerId)}' AND dealer_code = '${safeQuoteForZcql(integration.dealer_code)}' LIMIT 1`
  );
  const zohoLeadId = leadRows[0]?.[LEADS_TABLE]?.crm_record_id;
  if (!zohoLeadId) return [];
  const mappingRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT external_crm_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND zoho_lead_id = '${safeQuoteForZcql(zohoLeadId)}' LIMIT 1`
  );
  const externalId = mappingRows[0]?.[LEAD_INTEGRATIONS_TABLE]?.external_crm_lead_id;
  return externalId ? [String(externalId)] : [];
}

// Most items per list in the test drive log line.
const TEST_DRIVE_LOG_ITEMS = 10;
function dealerStudioTestDriveLogLine(translated, dealerCode) {
  const show = (value) => value || '-';
  const list = (items, format) => {
    const shown = items.slice(0, TEST_DRIVE_LOG_ITEMS).map(format).join('; ');
    return items.length > TEST_DRIVE_LOG_ITEMS ? `${shown}; +${items.length - TEST_DRIVE_LOG_ITEMS} more` : shown;
  };
  const drives = list(translated.testDrives, (d) => `${show(d.status)} out=${show(d.checkedOutAt)} in=${show(d.checkedInAt)}`);
  const appointments = list(translated.appointments, (a) => `${show(a.purpose)}/${show(a.status)} at=${show(a.startsAt)}`);
  return `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${dealerCode}, `
    + `leads ${translated.leadIds.join(',') || '-'}, status_type ${translated.statusType || '-'}): `
    + `${translated.appointments.length} appointment(s) [${appointments}], `
    + `${translated.testDrives.length} test drive(s) [${drives}]`;
}

async function processInboundWebhookForDealerStudio(catalystApp, integration, externalPayload, zohoCrmService) {
  const requestReference = crypto.randomUUID();
  const fieldMappings = await getFieldMappings(catalystApp, integration.ROWID);
  const statusMappings = await getStatusMappings(catalystApp, integration.ROWID);
  const translated = translateDealerStudioWebhook(externalPayload, fieldMappings);
  const candidates = translated.clusterId ? [...translated.leadIds, translated.clusterId] : translated.leadIds;

  if (candidates.length === 0) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Webhook payload carries no lead or cluster id');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }
  if (translated.appointments.length > 0 || translated.testDrives.length > 0) {
    // MG has no field for appointments or test-drive progress; only a Completed
    // test drive comes back (Enquiry Outcome Test Drive and the Test Drive Date).
    // Each one's status and times are logged so a missing Test Drive Date can be
    // traced to what Dealer Studio sent (30 Nov 2026). No customer data.
    logger.info('crmIntegrationService', dealerStudioTestDriveLogLine(translated, integration.dealer_code));
  }
  if (translated.skippedVehicle.length > 0) {
    logger.info(
      'crmIntegrationService',
      `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}): ${translated.skippedVehicle.join(' and ')} not in MG's list, not applied`
    );
  }
  // Activity-based Follow-up 1 / 2: the post's activity list may move a waiting lead
  // on even when it carries no status (dealerActivityFollowUp.js).
  const activitySummary = isDealerStudioActivityFollowUpEnabled() && translated.hasLeadEvents
    ? dealerActivityFollowUp.summarizeActivities(translated.leadEvents) : null;
  const hasUpdate = translated.hasUpdate || activitySummary !== null;

  if (!translated.hasUpdate && !translated.hasLeadEvents) {
    logger.info(
      'crmIntegrationService',
      `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}) has no status, outcome or editable field; nothing to apply to MG`
    );
    return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  }

  let targets = await mappedExternalLeadIds(catalystApp, integration, translated.leadIds);
  if (targets.length === 0 && translated.clusterId) {
    targets = await mappedExternalLeadIds(catalystApp, integration, [translated.clusterId]);
  }
  if (targets.length === 0) targets = await leadIdsByProviderId(catalystApp, integration, translated.provider);

  // The dealer's activity log (calls, SMS, emails, notes) is kept for the portal,
  // against every MG lead of the cluster. Never fails or holds the webhook.
  if (translated.hasLeadEvents && targets.length > 0) {
    await leadActivityService.recordDealerActivities(catalystApp, {
      zohoLeadIds: await zohoLeadIdsForExternal(catalystApp, integration, targets),
      integration,
      events: translated.leadEvents,
      snapshotAt: translated.snapshotAt,
      complete: translated.leadEventsComplete,
    });
  }

  if (!hasUpdate) {
    logger.info(
      'crmIntegrationService',
      `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}) has no status, outcome or editable field; nothing to apply to MG`
    );
    return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  }
  // An activity-only post for a lead MG does not hold has nothing to act on: it is
  // acknowledged, not held as an unknown lead.
  if (targets.length === 0 && !translated.hasUpdate) return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  if (targets.length === 0) targets = [candidates[0]];

  // A completed test drive is an inbound enquiry outcome. It needs a mapping
  // row to travel through the shared path; the dealer's own is used when it has
  // one, else the default (the admin map keeps it off the outbound payload).
  const inboundMappings = [
    ...fieldMappings,
    ...(fieldMappings.some((m) => m.source_field === 'enquiry_outcome')
      ? [] : [{ source_field: 'enquiry_outcome', target_field: translated.outcomeTarget, data_type: 'string', required: false }]),
    // Dealer edits (name, contact, opt-in, model, variant) that have no row in the dealer's own map.
    ...translated.syntheticMappings,
  ];
  const record = {
    ...translated.record,
    ...(translated.lost ? { [FUSION_LOST_DETAIL]: translated.lost } : {}),
    ...(activitySummary ? { [dealerActivityFollowUp.ACTIVITY_FOLLOW_UP]: activitySummary } : {}),
  };

  // A cluster can hold several leads (Dealer Studio groups leads that share a contact
  // detail) but carries ONE set of contact fields: the name, postcode, opt-in and car
  // are those of the latest lead. Status and outcome belong to the cluster and go to
  // every lead in it; the contact fields go only to the lead they belong to (the one
  // MG's enquiry id names in `provider`), or to the only lead there is. With several
  // leads and no way to tell, they are not applied: renaming the others was the bug
  // (11 Nov 2026, "lead 17" written over leads 13, 15 and 16).
  const editKeys = new Set(translated.fieldEdits.map(({ source }) =>
    fieldMappings.find((m) => m.source_field === source)?.target_field || `__ds_${source}`));
  let editOwners = null; // null = every target takes the edits
  if (editKeys.size > 0 && targets.length > 1) {
    const owners = await leadIdsByProviderId(catalystApp, integration, translated.provider);
    editOwners = new Set(owners.filter((id) => targets.includes(id)));
    if (editOwners.size === 0) {
      logger.info(
        'crmIntegrationService',
        `Dealer Studio cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}) covers ${targets.length} leads and names no owner: contact field edits not applied`
      );
    }
  }

  const results = [];
  for (const externalLeadId of targets) {
    const leadRecord = { ...record };
    if (editOwners && !editOwners.has(String(externalLeadId))) {
      editKeys.forEach((key) => { delete leadRecord[key]; });
      // Nothing left for this lead (only contact edits were in the post).
      if (!Object.keys(leadRecord).some((key) => key !== 'modified_at')) continue;
    }
    results.push(await processResolvedInboundLead(
      catalystApp, integration, externalLeadId, leadRecord,
      inboundMappings, statusMappings, requestReference, zohoCrmService
    ));
  }
  if (results.length === 0) return { ok: true, skipped: true, reason: 'CLUSTER_EDITS_NOT_ASSIGNED' };
  if (results.length === 1) return results[0];
  const pending = results.find((result) => result?.held && !result?.terminal);
  return {
    ok: true,
    leads: results.length,
    ...(pending ? { held: true, reason: pending.reason } : {}),
    ...(!pending && results.every((result) => result?.terminal) ? { terminal: true, reason: results[0].reason } : {}),
  };
}

async function processInboundWebhook(catalystApp, integration, externalPayload, zohoCrmService) {
  if (integration.crm_type === 'ZOHO_CRM') {
    return processInboundWebhookForZohoCrm(catalystApp, integration, externalPayload, zohoCrmService);
  }
  if (integration.crm_type === 'DEALER_STUDIO') {
    return processInboundWebhookForDealerStudio(catalystApp, integration, externalPayload, zohoCrmService);
  }

  const requestReference = crypto.randomUUID();
  const fieldMappings = await getFieldMappings(catalystApp, integration.ROWID);
  const statusMappings = await getStatusMappings(catalystApp, integration.ROWID);

  const { externalLeadId, record: externalRecord, hasStatus, hasFieldEdits, hasTestDrive, syntheticMappings = [] } = resolveInboundRecord(integration, externalPayload, fieldMappings);
  if (externalLeadId && !hasStatus && !hasFieldEdits && !hasTestDrive) {
    // A status-like field we do not read (28 Oct 2026: Fusion renamed
    // `status` to `enquiryStatus` and five updates were acknowledged unread).
    // Raised as a mapping failure so it is noticed the same day; the stored
    // event keeps the field, so it can be replayed once the reader is fixed.
    const statusTarget = fieldMappings.find((m) => m.source_field === 'lead_status')?.target_field;
    const unreadStatusFields = unreadFusionStatusFields(externalPayload, statusTarget);
    if (unreadStatusFields.length > 0) {
      // Held, not acknowledged as done: the event stays PENDING and the lead
      // mapping HELD, like an unmapped status, so it is not counted as applied.
      const heldMappingRows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_crm_lead_id = '${safeQuoteForZcql(externalLeadId)}' LIMIT 1`
      );
      const heldMapping = heldMappingRows[0]?.[LEAD_INTEGRATIONS_TABLE] || null;
      const heldReason = `UNREAD_STATUS_FIELD:${unreadStatusFields.join(',')}`;
      if (heldMapping) await markMappingHeld(catalystApp, heldMapping.ROWID, heldReason);
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: heldMapping?.zoho_lead_id || null,
        external_lead_id: externalLeadId,
        status: 'FAILED',
        error_message: `UNREAD_STATUS_FIELD: ${unreadStatusFields.join(', ')}`,
        request_reference: requestReference,
      }, {
        scenarioCode: 'Unhappy 4',
        scenarioMessage: `Mapping failure — Fusion sent ${unreadStatusFields.join(', ')}, which is not read as the status`,
        reason: `Fusion webhook for ${externalLeadId} has a status field the middleware does not read (${unreadStatusFields.join(', ')}); nothing was applied to MG.`,
      });
      return { ok: true, skipped: true, held: true, reason: 'UNREAD_STATUS_FIELD', fields: unreadStatusFields };
    }
    // Fusion notes, activities and the like: nothing for MG to take, and
    // nothing to hold. Acknowledged so Fusion does not retry it.
    logger.info(
      'crmIntegrationService',
      `Fusion webhook for ${externalLeadId} (dealer ${integration.dealer_code}) has no status; nothing to apply to MG`
    );
    return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  }
  if (!externalLeadId) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Webhook payload missing external lead id');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  return processResolvedInboundLead(
    catalystApp, integration, externalLeadId, externalRecord,
    [...fieldMappings, ...syntheticMappings], statusMappings, requestReference, zohoCrmService
  );
}

/**
 * Zoho-as-dealer-CRM path. A single Zoho notification can carry
 * multiple changed record ids (Zoho batches these), and — unlike a
 * generic REST webhook — carries no field values at all, only which
 * ids/fields changed. Each id must be fetched individually from the
 * dealer's Zoho org via getLead() before it can be mapped.
 *
 * Each id is processed independently: one id's failure (bad mapping,
 * transient Zoho error, etc.) must not prevent the others in the same
 * notification from syncing. Per-id outcomes are still written to
 * integration_logs exactly as before — this only changes how
 * externalLeadId/externalRecord get resolved, and how multiple ids in
 * one call are handled. The whole call is only reported as FAILED
 * (bubbled up to mark the webhook_events row) if every id in the batch
 * failed; markWebhookEventStatus/the HTTP response otherwise reflects
 * a pending result when failed IDs are durably retained; unretained
 * failures are surfaced so the sender can redeliver.
 */
async function processInboundWebhookForZohoCrm(catalystApp, integration, externalPayload, zohoCrmService) {
  const fieldMappings = await getFieldMappings(catalystApp, integration.ROWID);
  const statusMappings = await getStatusMappings(catalystApp, integration.ROWID);
  const adapter = crmAdapterFactory.getAdapter(integration.crm_type);

  const ids = Array.isArray(externalPayload.ids) ? externalPayload.ids : [];
  if (ids.length === 0) {
    const requestReference = crypto.randomUUID();
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Zoho notification payload missing ids');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  const results = [];
  let lastError = null;

  for (const externalLeadId of ids) {
    const requestReference = crypto.randomUUID();
    try {
      let zohoRecord;
      try {
        const fetched = await withCrmApiLimit(integration.crm_type,
          () => adapter.getLead(catalystApp, integration, externalLeadId), integration.ROWID);
        zohoRecord = fetched.raw?.data?.[0];
        if (!zohoRecord) throw Object.assign(new Error('Dealer returned no record'), { code: 'DEALER_RECORD_NOT_FOUND' });
      } catch (fetchError) {
        // Fetch failures happen before resolved-record processing creates a log.
        // Preserve the external ID durably before returning an acknowledged hold.
        await writeLog(catalystApp, {
          integration_id: integration.ROWID,
          dealer_code: integration.dealer_code,
          direction: 'EXTERNAL_CRM_TO_ZOHO', operation: 'UPDATE_LEAD',
          external_lead_id: externalLeadId, status: 'FAILED',
          error_message: `DEALER_FETCH_FAILED:${fetchError.code || fetchError.response?.status || 'UNAVAILABLE'}`.slice(0, 500),
          request_reference: requestReference,
        }, { scenarioCode: 'Unhappy 4', requirePersistence: true, notify: false });
        results.push({ externalLeadId, ok: false, held: true, error: 'DEALER_FETCH_FAILED' });
        continue;
      }

      const affectedFields = extractAffectedFieldNames(externalPayload, externalLeadId); 

      const result = await processResolvedInboundLead(
        catalystApp, integration, externalLeadId, zohoRecord,
        fieldMappings, statusMappings, requestReference, zohoCrmService,affectedFields 
      );
      results.push({ externalLeadId, ...result });
    } catch (err) {
      // A later durable mapping hold must not mask an earlier item whose
      // retry work could not be stored and turn the whole response into 202.
      if (!lastError || lastError.code === 'LEAD_MAPPING_NOT_FOUND'
        || err.code === 'INBOUND_WORK_NOT_PERSISTED') lastError = err;
      results.push({
        externalLeadId,
        ok: false,
        held: err.code === 'LEAD_MAPPING_NOT_FOUND',
        error: err.code || err.message,
      });
    }
  }

  // An exception outside the durable fetch hold is not acknowledged as
  // successful merely because another item worked. Redelivery remains safe
  // through the per-record state/echo checks.
  if (lastError) throw lastError;
  const held = results.some((r) => r.held && !r.terminal);
  return { ok: true, held, ...(held ? { reason: 'BATCH_ITEMS_PENDING' } : {}), results };
}

async function replayInboundLead(
  catalystApp, integration, externalLeadId, zohoCrmService = oemCrmService, { replay = false } = {}
) {
  const [fieldMappings, statusMappings] = await Promise.all([
    getFieldMappings(catalystApp, integration.ROWID),
    getStatusMappings(catalystApp, integration.ROWID),
  ]);
  const adapter = crmAdapterFactory.getAdapter(integration.crm_type);

  // A dealer record we hold a reference for but which the dealer CRM can no
  // longer produce is Unhappy 11 (partial transaction), NOT a mapping fault:
  // MG believes the lead was delivered and the dealer has nothing. The
  // register calls this the most damaging failure precisely because neither
  // side sees it, so it gets its own code rather than being folded into
  // FIELD_MAPPING_INVALID.
  let fetched;
  try {
    fetched = await withCrmApiLimit(integration.crm_type, () => adapter.getLead(catalystApp, integration, externalLeadId), integration.ROWID);
  } catch (err) {
    if (err.response?.status === 404 || err.response?.status === 204) {
      const missing = new Error(`Dealer record ${externalLeadId} no longer exists at the dealer CRM`);
      missing.code = 'DEALER_RECORD_NOT_FOUND';
      missing.externalLeadId = externalLeadId;
      throw missing;
    }
    throw err;
  }

  const raw = fetched.raw;
  const externalRecord = Array.isArray(raw?.data)
    ? raw.data[0]
    : (raw?.data && typeof raw.data === 'object' ? raw.data : raw);
  if (!externalRecord || typeof externalRecord !== 'object') {
    const err = new Error(`Dealer record ${externalLeadId} no longer exists at the dealer CRM`);
    err.code = 'DEALER_RECORD_NOT_FOUND';
    err.externalLeadId = externalLeadId;
    throw err;
  }
  return processResolvedInboundLead(
    catalystApp,
    integration,
    externalLeadId,
    externalRecord,
    fieldMappings,
    statusMappings,
    crypto.randomUUID(),
    zohoCrmService,
    null,
    { replay }
  );
}

/**
 * Whether held updates for this dealer are replayed from stored webhook
 * events: a CRM that cannot be read back (Fusion SD) with
 * INBOUND_EVENT_STORE on (Batch 6, audit M8).
 */
function canReplayFromStoredEvents(integration) {
  return usesInboundEventStore(integration) && !crmAdapterFactory.supports(integration.crm_type, 'getLead');
}

// Stored events of one dealer lead read per replay (OEM review 4.3: was 10).
const STORED_EVENTS_TO_SCAN = 50;

// How long a Dealer Studio or Fusion SD webhook waits for the lead's lock before it
// is held (about 3.4 s in all, inside Dealer Studio's push timeout). A test may
// shorten it.
let DEALER_STUDIO_CLAIM_RETRY_DELAYS_MS = [700, 1200, 1500];
const CLAIM_WAIT_CRM_TYPES = new Set(['DEALER_STUDIO', 'FUSION_SD']);

function storedEventTime(event, resolved) {
  return pathPolicy.parseTimestamp(resolved.record?.modified_at || resolved.record?.[FUSION_LOST_DETAIL]?.at)
    || parseProjectDateTime(event.CREATEDTIME)
    || null;
}

/**
 * Replays a held dealer update from the stored webhook events of that dealer
 * lead (OEM review 4.3). Events not yet done (anything but SUCCESS) that carry
 * a status or a permitted field edit are applied oldest first, by the dealer's
 * own event time, each marked SUCCESS once applied (the stale-event guard
 * quarantines one older than what the lead already holds). The first event
 * that is held again stops the run, keeping the order. With no unfinished
 * event left, the newest event carrying a status is applied, as before.
 * Returns a held result, writing nothing, when no usable event is stored.
 */
async function replayInboundLeadFromStoredEvent(
  catalystApp, integration, externalLeadId, zohoCrmService = oemCrmService, { replay = true } = {}
) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${WEBHOOK_EVENTS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_lead_id = '${safeQuoteForZcql(externalLeadId)}' ORDER BY CREATEDTIME DESC, ROWID DESC LIMIT ${STORED_EVENTS_TO_SCAN}`
  );
  const [fieldMappings, statusMappings] = await Promise.all([
    getFieldMappings(catalystApp, integration.ROWID),
    getStatusMappings(catalystApp, integration.ROWID),
  ]);

  // Newest first, as read.
  const candidates = [];
  for (const wrapped of rows) {
    const event = wrapped[WEBHOOK_EVENTS_TABLE];
    if (!event.payload_encrypted) continue;
    let payload;
    try {
      payload = JSON.parse(integrationAuthService.decrypt(event.payload_encrypted));
    } catch (err) {
      logger.error('crmIntegrationService', `Stored webhook event ${event.ROWID} could not be read; skipped`, err);
      continue;
    }
    if (!payload || typeof payload !== 'object') continue;
    const resolved = resolveInboundRecord(integration, payload, fieldMappings);
    if (String(resolved.externalLeadId || '') !== String(externalLeadId)) continue;
    if (!resolved.hasStatus && !resolved.hasFieldEdits) continue;
    candidates.push({ event, resolved, at: storedEventTime(event, resolved) });
  }

  const apply = async ({ event, resolved }) => {
    const result = await processResolvedInboundLead(
      catalystApp, integration, externalLeadId, resolved.record,
      [...fieldMappings, ...(resolved.syntheticMappings || [])], statusMappings,
      crypto.randomUUID(), zohoCrmService, null, { replay }
    );
    if (!result?.held || result?.terminal) {
      try {
        await markWebhookEventStatus(catalystApp, event.ROWID, 'SUCCESS',
          result?.terminal ? `TERMINAL:${result.reason}` : undefined);
      } catch (err) {
        logger.error('crmIntegrationService', `Could not mark stored webhook event ${event.ROWID} SUCCESS`, err);
      }
    }
    return result;
  };

  const unfinished = candidates
    .filter(({ event }) => event.processing_status !== 'SUCCESS')
    .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  if (unfinished.length > 0) {
    // The net change, not every step: a status-only event that a newer
    // unfinished status supersedes is closed without being applied, so an
    // intermediate status is never written to MG on the way.
    const newestStatusAt = Math.max(...unfinished
      .filter(({ resolved }) => resolved.hasStatus)
      .map(({ at }) => at?.getTime() ?? 0));
    let result;
    for (const candidate of unfinished) {
      const superseded = candidate.resolved.hasStatus && !candidate.resolved.hasFieldEdits
        && (candidate.at?.getTime() ?? 0) < newestStatusAt;
      if (superseded) {
        try {
          await markWebhookEventStatus(catalystApp, candidate.event.ROWID, 'SUCCESS', 'TERMINAL:SUPERSEDED');
        } catch (err) {
          logger.error('crmIntegrationService', `Could not close superseded stored webhook event ${candidate.event.ROWID}`, err);
        }
        continue;
      }
      result = await apply(candidate);
      if (result?.held && !result?.terminal) return result;
    }
    return result;
  }

  const newestWithStatus = candidates.find(({ resolved }) => resolved.hasStatus);
  if (newestWithStatus) return apply(newestWithStatus);
  return { skipped: true, held: true, reason: 'NO_STORED_EVENT' };
}

/**
 * Shared tail end of the inbound flow, once a single external lead id
 * and its flat field-value record are in hand — identical for a
 * generic REST dealer CRM (externalRecord = the raw webhook payload)
 * and a Zoho-dealer-CRM lead (externalRecord = the record fetched via
 * getLead()). This is the unchanged body that used to live directly
 * inside processInboundWebhook, from the lead-mapping lookup onward.
 */
async function processResolvedInboundLead(
  catalystApp, integration, externalLeadId, externalRecord,
  fieldMappings, statusMappings, requestReference, zohoCrmService,
  affectedFields = null,
  { replay = false } = {}
) {
  // replay: this is the Unhappy 4 replay sweep re-checking an update that
  // is already held with an open FAILED log. A still-failing replay must
  // not add a second timeline entry or a second alert — the original
  // Unhappy 4 stays the single open record until it is resolved.
  const mappingRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND dealer_code = '${safeQuoteForZcql(integration.dealer_code)}' AND external_crm_lead_id = '${safeQuoteForZcql(externalLeadId)}' LIMIT 1`
  );

  if (mappingRows.length === 0) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'LEAD_MAPPING_NOT_FOUND',
      request_reference: requestReference,
    }, {
      scenarioCode: 'Unhappy 7',
      notify: true,
      reason: `Dealer update ${externalLeadId} arrived before its lead mapping existed; queued for replay.`,
    });
    const err = new Error(`No lead mapping found for external lead ${externalLeadId}`);
    err.code = 'LEAD_MAPPING_NOT_FOUND';
    throw err;
  }

  const mapping = mappingRows[0][LEAD_INTEGRATIONS_TABLE];

  // Claimed for the duration of this whole attempt — every write this
  // function can make (the Unhappy 7/6/4 holds below, and the actual MG
  // write + its two local bookkeeping writes) sits inside this closure.
  // Reuses the EXACT SAME claim mechanism/table/key format
  // syncLeadToExternalCrm already uses for outbound sync, keyed
  // identically (`lead:${mapping.zoho_lead_id}`), so an
  // inbound webhook for this lead and an outbound MG->dealer sync for
  // the SAME lead, including a new dealer after reassignment, coordinate on one lock — not two separate
  // locks that could still race each other. See outboundSyncClaimService.js;
  // nothing about that file changes for this.
  const runClaimed = () => outboundSyncClaimService.withOutboundSyncClaim(
    catalystApp,
    integration.ROWID,
    mapping.zoho_lead_id,
    requestReference,
    () => attemptInboundLeadUpdate(
      catalystApp, integration, externalLeadId, externalRecord,
      fieldMappings, statusMappings, requestReference, zohoCrmService,
      affectedFields, replay, mapping
    )
  );
  let claimResult = await runClaimed();
  // Dealer Studio posts the cluster the moment MG creates or updates a lead, while
  // that push still holds the lead's lock, and it neither retries nor can be
  // replayed from stored events. So wait out a busy lock for a few seconds
  // instead of holding the post, or a status change in that window is lost.
  // Fusion SD gets the same wait (17 Nov 2026): one save in Fusion can post two
  // webhooks in the same second, and the second lost the lock, so its status
  // change was held and, without INBOUND_EVENT_STORE, never applied.
  if (CLAIM_WAIT_CRM_TYPES.has(integration.crm_type) && !replay) {
    for (const waitMs of DEALER_STUDIO_CLAIM_RETRY_DELAYS_MS) {
      if (!(claimResult?.skipped && claimResult.reason === 'CONCURRENT_SYNC_IN_PROGRESS')) break;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      claimResult = await runClaimed();
    }
  }

  if (claimResult?.skipped && ['CONCURRENT_SYNC_IN_PROGRESS', 'CLAIM_UNAVAILABLE'].includes(claimResult.reason)) {
    // CLAIM_UNAVAILABLE: the claim could not be stored (SYNC_CLAIM_FAIL_CLOSED,
    // Batch 8); held for the replay sweep the same way.
    const holdCode = claimResult.reason === 'CLAIM_UNAVAILABLE' ? 'CLAIM_UNAVAILABLE' : 'CONCURRENT_UPDATE_IN_PROGRESS';
    // A fresh (non-replay) delivery that loses the claim race must not be
    // silently dropped — nothing would ever pick it up again. Hold it the
    // same way every other "can't apply this right now" case in this
    // function already does, so inboundReplayScheduler.js's existing
    // sweep finds and retries it. A replay call that loses the race is
    // already a held/FAILED row from a prior attempt — inboundReplayScheduler.js's
    // own `replay?.held` check (which this result's `held: true` below
    // satisfies) already re-marks it attempted without a second log entry.
    if (!replay) {
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'FAILED',
        error_message: holdCode,
        request_reference: requestReference,
      }, {
        scenarioCode: 'Unhappy 4',
        scenarioMessage: holdCode === 'CLAIM_UNAVAILABLE'
          ? 'The update could not be locked against concurrent changes; queued for automatic retry.'
          : 'Another update for this lead was already in progress; queued for automatic retry.',
        notify: mapping.last_error !== holdCode,
        reason: holdCode === 'CLAIM_UNAVAILABLE'
          ? 'The sync claim for this lead could not be stored, so the update was not applied without duplicate protection; it will be retried automatically.'
          : 'A concurrent inbound or outbound operation for this lead was already in progress when this update arrived; it will be retried automatically.',
      });
      await markMappingHeld(catalystApp, mapping.ROWID, holdCode);
    }
    return { ...claimResult, held: true };
  }

  return claimResult;
}

/**
 * After a dealer change is applied to MG: sets, in the snapshot of what was
 * last sent to the dealer, the fields that change touched to what MG would
 * now send for them. Without a snapshot (a lead delivered before the switch)
 * only those fields are recorded, so the next update still sends every other
 * field, including an MG edit that has not reached the dealer yet. Never
 * fails the update.
 */
async function recordDealerChangeAsSent(catalystApp, integration, mapping, leadAfter, dealerChange, fieldMappings, statusMappings) {
  let current;
  try {
    current = buildOutboundPayload(leadAfter, fieldMappings, statusMappings, {
      crmType: integration.crm_type,
      operation: 'UPDATE_LEAD',
    });
  } catch (err) {
    logger.error('crmIntegrationService', `Could not record dealer change as sent for lead ${mapping.zoho_lead_id}`, err);
    return;
  }
  const next = { ...(sentPayloadSnapshot.read(mapping) || {}) };
  fieldMappings
    .filter((row) => Object.prototype.hasOwnProperty.call(dealerChange, row.source_field) && row.target_field)
    .forEach(({ target_field: target }) => {
      if (current[target] === undefined) delete next[target];
      else next[target] = current[target];
    });
  await sentPayloadSnapshot.store(catalystApp, mapping.ROWID, next);
}


// What a Fusion dealer reported as Won or Delivered. These have no MG status, so the first one
// only sets the outcome (and is logged with the dealer's word); a later one (Won, then Delivered)
// changes nothing in MG and used to leave no trace. It is now recorded once per change of word, so
// the lead page can show Fusion's current status. Never fails the webhook.
async function recordFusionDealerStatus(catalystApp, { integration, mapping, externalLeadId, existingLeadRow, status, requestReference }) {
  try {
    const latest = await dealerStatusService.readLatestDealerStatus(catalystApp, mapping.zoho_lead_id);
    if (latest && dealerStatusService.same(latest.status, status)) return false;
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'SUCCESS',
      request_reference: requestReference,
      field_changes: JSON.stringify([{
        field: 'dealer_status', from: latest?.status || '', to: status,
        raw_dealer_value: status, received_at: new Date().toISOString(),
      }]),
    }, { scenarioCode: 'Happy 5', leadRow: existingLeadRow });
    return true;
  } catch (err) {
    logger.error('crmIntegrationService', `Could not record Fusion status "${status}" for lead ${mapping?.zoho_lead_id}`, err);
    return false;
  }
}

// An order outcome goes to Fusion as Won. A dealer that has since marked the lead Delivered must not
// be sent Won over it: the status goes out as Delivered (the dealer's own word) instead.
async function keepFusionStatusAhead(catalystApp, payload, fieldMappings, zohoLeadId) {
  try {
    const statusMapping = fieldMappings.find((m) => m.source_field === 'lead_status' && m.target_field);
    const target = statusMapping?.target_field;
    if (!target || !dealerStatusService.same(payload[target], 'Won')) return;
    const latest = await dealerStatusService.readLatestDealerStatus(catalystApp, zohoLeadId);
    if (latest && dealerStatusService.same(latest.status, 'Delivered')) payload[target] = 'Delivered';
  } catch (err) {
    logger.error('crmIntegrationService', `Could not check the dealer's status for lead ${zohoLeadId}`, err);
  }
}

// Mapping states in which an MG change has not reached the dealer yet and a
// retry (or, once stopped, an admin replay) will send it. Only outbound
// failures set them.
const OUTBOUND_PENDING_STATES = new Set(['FAILED', 'FAILED_CRITICAL', 'RETRY_EXHAUSTED']);

function keepsPendingOutboundRetry(mapping) {
  return isKeepOutboundRetryOnInboundEnabled() && OUTBOUND_PENDING_STATES.has(mapping?.sync_status);
}

// Fusion enquiryStatus values with no MG meaning (Q1, 13 Oct 2026).
const FUSION_UNAPPLIED_STATUSES = new Set(['won', 'delivered']);
// MG's stored value for the Retail Order outcome (Enquiry_Outcome picklist).
const FUSION_WON_OUTCOME = 'Purchase';
// MG's status for a lead the dealer has marked Won (only for a lead MG still has waiting).
const FUSION_WON_STATUS = 'Contacted';
// MG's status for a lead with a completed test drive (only for a lead MG still has waiting).
const TEST_DRIVE_STATUS = 'Contacted';

// The outcome when a dealer closes an enquiry (Dealer Studio converted / delivered,
// Fusion Won / Delivered) depends on the Lead Department (MG weekly meeting and
// minutes, 24 Nov 2026): a Service or Customer Care enquiry (e.g. a Service Booking)
// is never a Retail Order, it is "Actioned" (MG relabelled the Enquiry_Outcome value
// "Outcome Not Required"). Sales, and for now every other department (General, Parts:
// awaiting MG's answer), keep Retail Order.
const ACTIONED_OUTCOME = 'Outcome Not Required';
const ACTIONED_DEPARTMENTS = new Set(['service', 'customer care']);
// MG's labels and stored values for the same outcome, for comparing with MG's record.
const OUTCOME_ALIASES = Object.freeze({ 'retail order': 'purchase', actioned: 'outcome not required' });

function closedEnquiryOutcome(leadRow) {
  const department = String(leadRow?.lead_department ?? '').trim().toLowerCase();
  return ACTIONED_DEPARTMENTS.has(department) ? ACTIONED_OUTCOME : FUSION_WON_OUTCOME;
}

function sameOutcome(a, b) {
  const norm = (value) => {
    const key = String(value ?? '').trim().toLowerCase();
    return OUTCOME_ALIASES[key] || key;
  };
  return norm(a) === norm(b);
}
// Fusion "Lost" sets MG's status to Lost Lead and its Enquiry Outcome to Lost, unless
// the lead already has an order outcome (those are final and are never replaced).
const FUSION_LOST_STATUS = 'Lost Lead';
const FUSION_LOST_OUTCOME = 'Lost';
const FUSION_FINAL_OUTCOMES = new Set(['purchase', 'retail order', 'on-sold', 'on-sold demo', 'fleet order', 'lost']);

function hasProgressedBeyondWaiting(mgStatus) {
  const status = String(mgStatus ?? '').trim();
  return status !== '' && status !== '-None-' && !pathPolicy.isWaitingForDealerActionStatus(status);
}

// Whether the dealer status is exactly what MG's current status is sent out as.
function isCurrentOutboundStatus(mgStatus, dealerStatus, statusMappings) {
  try {
    const sent = leadMappingService.mapStatus(mgStatus, statusMappings, 'ZOHO_TO_EXTERNAL');
    return pathPolicy.normalizeStatus(sent) === pathPolicy.normalizeStatus(dealerStatus);
  } catch {
    return false; // MG-only or unmapped status: nothing of it was sent
  }
}

// How far ahead of this server's clock a dealer's event time may be and still
// be trusted as an ordering key and a business date.
const EVENT_TIME_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * When the dealer's change happened, as the event states it: Zoho's
 * Modified_Time, Fusion's pushed_at (kept as modified_at, or on the Lost detail)
 * or Dealer Studio's updated_at (modified_at). Null when absent, unreadable or
 * implausibly in the future.
 */
function inboundEventTime(externalRecord) {
  const raw = externalRecord?.Modified_Time || externalRecord?.modified_at || externalRecord?.[FUSION_LOST_DETAIL]?.at;
  const at = pathPolicy.parseTimestamp(raw);
  if (!at || at.getTime() > Date.now() + EVENT_TIME_FUTURE_TOLERANCE_MS) return null;
  return at;
}

/** The mapping's last applied inbound event time, read inside the lead lock; null when none or no column. */
async function lastAppliedInboundEventTime(catalystApp, mappingRowId) {
  try {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE ROWID = ${Number(mappingRowId)} LIMIT 1`
    );
    return pathPolicy.parseTimestamp(rows[0]?.[LEAD_INTEGRATIONS_TABLE]?.last_inbound_event_at);
  } catch (err) {
    logger.error('crmIntegrationService', `Could not read the last applied event time of mapping ${mappingRowId}; ordering not checked`, err);
    return null;
  }
}

/** Moves the marker forward only. Best effort: a missing column is logged once per call, never fatal. */
async function recordAppliedInboundEventTime(catalystApp, mappingRowId, eventAt, previous) {
  if (!eventAt || (previous && previous >= eventAt)) return;
  try {
    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mappingRowId,
      last_inbound_event_at: toCatalystDateTime(eventAt),
    });
  } catch (err) {
    logger.error(
      'crmIntegrationService',
      `Could not record the applied event time on mapping ${mappingRowId} (does lead_integrations.last_inbound_event_at exist?)`,
      err
    );
  }
}

/**
 * Runs inside the lead's mutation lock (OEM review 4.2). An event older than
 * the last one applied to this lead is quarantined, not applied: a late or
 * replayed "Lost" must not overwrite a newer "Prospect Lost". An event with no
 * readable time is applied as before but never moves the marker. Every event
 * that is evaluated without being held moves the marker forward.
 */
async function attemptInboundLeadUpdate(
  catalystApp, integration, externalLeadId, externalRecord,
  fieldMappings, statusMappings, requestReference, zohoCrmService,
  affectedFields, replay, mapping
) {
  const guard = isInboundStaleEventGuardEnabled() && mapping?.ROWID;
  const eventAt = guard ? inboundEventTime(externalRecord) : null;
  const lastApplied = eventAt ? await lastAppliedInboundEventTime(catalystApp, mapping.ROWID) : null;
  if (eventAt && lastApplied && eventAt < lastApplied) {
    logger.info(
      'crmIntegrationService',
      `Stale event for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}): event ${eventAt.toISOString()} is older than the last applied ${lastApplied.toISOString()}; not applied`
    );
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'SKIPPED',
      error_message: 'STALE_EVENT',
      request_reference: requestReference,
      field_changes: JSON.stringify([{ field: 'event_time', event_at: eventAt.toISOString(), last_applied_at: lastApplied.toISOString() }]),
    }, { scenarioMessage: 'Older dealer event not applied over a newer one' });
    return { skipped: true, terminal: true, reason: 'STALE_EVENT' };
  }

  const result = await attemptInboundLeadUpdateCore(
    catalystApp, integration, externalLeadId, externalRecord,
    fieldMappings, statusMappings, requestReference, zohoCrmService,
    affectedFields, replay, mapping
  );
  if (eventAt && !result?.held) {
    await recordAppliedInboundEventTime(catalystApp, mapping.ROWID, eventAt, lastApplied);
  }
  return result;
}

async function attemptInboundLeadUpdateCore(
  catalystApp, integration, externalLeadId, externalRecord,
  fieldMappings, statusMappings, requestReference, zohoCrmService,
  affectedFields, replay, mapping
) {
  // NOTE: the echo check that used to sit here hashed `externalRecord`
  // (the dealer CRM's whole record) and compared it against a hash of
  // our mapped OUTBOUND payload. Those two objects never match, so it
  // never fired. It now happens after mapping, against a canonical
  // internal-state fingerprint — see the ECHO GUARD below.

  // Snapshot BEFORE update — the only chance to capture "from" values.
  const existingLeadRowsBefore = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(mapping.zoho_lead_id)}' LIMIT 1`
  );
  const existingLeadRow = existingLeadRowsBefore.length > 0 ? existingLeadRowsBefore[0][LEADS_TABLE] : null;

  if (!existingLeadRow) {
    if (!replay) await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'LEAD_MAPPING_NOT_FOUND',
      request_reference: requestReference,
    }, {
      scenarioCode: 'Unhappy 7',
      notify: mapping.last_error !== 'LEAD_MAPPING_NOT_FOUND',
      reason: 'Dealer update arrived before the corresponding MG lead mirror was available.',
    });
    await markMappingHeld(catalystApp, mapping.ROWID, 'LEAD_MAPPING_NOT_FOUND');
    const err = new Error(`MG lead ${mapping.zoho_lead_id} is not available yet; update held for replay`);
    err.code = 'LEAD_MAPPING_NOT_FOUND';
    throw err;
  }

  const currentIntegration = await readCurrentIntegration(catalystApp, integration);
  const currentDealer = await findDealerByCode(catalystApp, integration.dealer_code);
  let lifecycleReason = null;
  if (existingLeadRow.sync_status === 'Removed') lifecycleReason = 'LEAD_REMOVED';
  else if (existingLeadRow.dealer_code !== integration.dealer_code
    || currentIntegration?.dealer_code !== existingLeadRow.dealer_code) lifecycleReason = 'DEALER_ROUTING_INVALID';
  else if (integrationUnavailable(currentIntegration, 'inbound') || !currentDealer || currentDealer.sync_status === 'Removed') {
    lifecycleReason = 'DEALER_CONFIGURATION_INVALID';
  }
  if (lifecycleReason) return retireObsoleteMapping(catalystApp, integration, mapping.zoho_lead_id, lifecycleReason);
  // The event was authenticated/resolved against this configuration. Do not
  // apply its record using a different CRM configuration saved in the meantime.
  if (currentIntegration.crm_type !== integration.crm_type || currentIntegration.base_url !== integration.base_url) {
    throw Object.assign(new Error('Integration configuration changed during inbound processing'), { code: 'INTEGRATION_CONFIGURATION_CHANGED' });
  }
  if (resolveConsentValue(existingLeadRow.accept_privacy_policy) !== true) {
    return handleConsentMismatch(catalystApp, currentIntegration, existingLeadRow, mapping.zoho_lead_id,
      requestReference, 'INBOUND', resolveConsentValue(existingLeadRow.accept_privacy_policy));
  }
  integration = currentIntegration;

  const consentFieldMapping = fieldMappings.find((m) => m.source_field === 'accept_privacy_policy');
  if (consentFieldMapping) {
    const consentWasSent = Object.prototype.hasOwnProperty.call(
      externalRecord,
      consentFieldMapping.target_field
    );
    const rawIncomingConsent = consentWasSent
      ? externalRecord[consentFieldMapping.target_field]
      : existingLeadRow.accept_privacy_policy;
    const incomingConsentValue = resolveConsentValue(rawIncomingConsent);
    if (consentWasSent && incomingConsentValue !== true) {
      return handleConsentMismatch(
        catalystApp, integration, existingLeadRow, mapping.zoho_lead_id,
        requestReference, 'INBOUND', incomingConsentValue
      );
    }
  }

  // Status and privacy are governed separately: status must pass through
  // the approved status map, and MG is authoritative for privacy consent.
  // Copying either raw value through the generic mapper is what previously
  // allowed an unmapped dealer status or privacy edit to leak into MG.
  const effectiveFieldMappings = affectedFields
    ? fieldMappings.filter((mappingRow) => affectedFields.includes(mappingRow.target_field))
    : fieldMappings;
  const mappedUpdate = leadMappingService.mapExternalLeadToZoho(
    externalRecord,
    effectiveFieldMappings,
    { excludeSourceFields: ['lead_status', 'accept_privacy_policy'] }
  );

  // Whether this post itself carries a completed test drive, before an unchanged or
  // backwards outcome is dropped below (read for the Test Drive -> Contacted rule).
  const testDriveInPost = String(mappedUpdate.enquiry_outcome ?? '').trim().toLowerCase() === 'test drive';

  // Dealer Studio re-posts the cluster on every change, and Fusion re-sends the
  // newest test drive, so a completed test drive reappears after the lead has
  // become an order: it must not move the outcome backwards.
  if (
    ['DEALER_STUDIO', 'FUSION_SD'].includes(integration.crm_type) &&
    mappedUpdate.enquiry_outcome === 'Test Drive' &&
    !mayApplyTestDriveOutcome(existingLeadRow.enquiry_outcome)
  ) {
    delete mappedUpdate.enquiry_outcome;
  }

  // Dealer Studio re-posts every field on every change, in its own formatting: only a real
  // difference from MG's value is an edit (see dropFormattingOnlyChanges).
  const formattingOnlyDropped = integration.crm_type === 'DEALER_STUDIO'
    ? dropFormattingOnlyChanges(mappedUpdate, existingLeadRow) : 0;

  const statusFieldMapping = fieldMappings.find((m) => m.source_field === 'lead_status');
  const statusTargetField = statusFieldMapping ? statusFieldMapping.target_field : 'status';
  const incomingStatusValue = externalRecord[statusTargetField];

  let isStatusSync = affectedFields
    ? affectedFields.includes(statusTargetField)
    : Object.prototype.hasOwnProperty.call(externalRecord, statusTargetField);
  const fusionV2 = integration.crm_type === 'FUSION_SD' && isFusionInboundV2Enabled();

  // Unhappy 9 is decided on the dealer's RAW value, before the status
  // map can erase the distinction. Captured here so it survives into
  // the log classification below.
  const rawDealerStatus = incomingStatusValue;
  let fusionDealerStatus = null; // Fusion Won or Delivered that set the outcome on this event

  if (isStatusSync) {
    try {
      mappedUpdate.lead_status = leadMappingService.mapStatus(
        incomingStatusValue,
        statusMappings,
        'EXTERNAL_TO_ZOHO',
        { validDestinationValues: pathPolicy.getMgLeadStatusSet() }
      );
    } catch (err) {
      // Fusion Won / Delivered have no MG status. Like Dealer Studio's converted /
      // delivered, they set MG's Enquiry Outcome to Retail Order (stored as
      // "Purchase") and leave the Enquiry Status alone. An outcome the lead has
      // already moved to (Retail, Fleet, On-Sold, Lost) is never replaced. Not
      // held: a Fusion lead cannot be read back or replayed (no getLead), so a
      // hold would never clear. An admin inbound row for them still takes
      // precedence (it never reaches this catch).
      if (fusionV2 && FUSION_UNAPPLIED_STATUSES.has(pathPolicy.normalizeStatus(incomingStatusValue))) {
        if (!mayApplyTestDriveOutcome(existingLeadRow.enquiry_outcome)) {
          logger.info(
            'crmIntegrationService',
            `Fusion status "${incomingStatusValue}" for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}) leaves MG unchanged: the outcome is already "${existingLeadRow.enquiry_outcome}"`
          );
          await recordFusionDealerStatus(catalystApp, {
            integration, mapping, externalLeadId, existingLeadRow,
            status: String(incomingStatusValue).trim(), requestReference,
          });
          return { skipped: true, reason: 'FUSION_STATUS_NOT_APPLIED' };
        }
        // Retail Order, or Actioned for a Service / Customer Care enquiry (24 Nov 2026).
        mappedUpdate.enquiry_outcome = closedEnquiryOutcome(existingLeadRow);
        fusionDealerStatus = String(incomingStatusValue).trim();
        // A dealer that marks the lead Won has worked it, so a lead MG still has waiting
        // for the dealer (Not Contacted / Update Pending) also becomes Contacted
        // (MG, 17 Nov 2026). A lead MG has already progressed keeps its own status.
        if (!hasProgressedBeyondWaiting(existingLeadRow.lead_status)) {
          mappedUpdate.lead_status = FUSION_WON_STATUS;
          isStatusSync = true;
        } else {
          isStatusSync = false;
        }
      } else {
      const rawStatusScenario = pathPolicy.classifyDealerStatus(incomingStatusValue);
      const heldScenarioCode = rawStatusScenario?.code === 'Unhappy 9'
        ? 'Unhappy 9'
        : 'Unhappy 4';
      // Hold the raw value for review. Never write a blank or unapproved
      // status and never continue with a misleading success log. Spam/junk
      // remains Unhappy 9 while a missing or invalid map is corrected.
      logger.error(
        'crmIntegrationService',
        `Unmapped dealer status "${incomingStatusValue}" for dealer ${integration.dealer_code} — held pending an MG mapping decision`,
        err
      );
      if (!replay) {
        await writeLog(catalystApp, {
          integration_id: integration.ROWID,
          dealer_code: integration.dealer_code,
          direction: 'EXTERNAL_CRM_TO_ZOHO',
          operation: 'UPDATE_LEAD',
          zoho_lead_id: mapping.zoho_lead_id,
          external_lead_id: externalLeadId,
          status: 'FAILED',
          error_message: `STATUS_MAPPING_NOT_FOUND: dealer sent "${incomingStatusValue}"`,
          request_reference: requestReference,
        }, {
          scenarioCode: heldScenarioCode,
          unmappedStatusValue: incomingStatusValue,
          ...(heldScenarioCode === 'Unhappy 4' ? {
            scenarioMessage: `Mapping failure — dealer status "${incomingStatusValue}" is not in the approved map; held for an MG mapping decision`,
          } : {}),
          notify: mapping.last_error !== `UNMAPPED_STATUS:${incomingStatusValue}`,
          leadRow: existingLeadRow,
          reason: `Mapping failure: unmapped dealer status "${incomingStatusValue}" was held and not written to MG.`,
        });
      }

      await markMappingHeld(catalystApp, mapping.ROWID, `UNMAPPED_STATUS:${incomingStatusValue}`);
      return {
        skipped: true,
        held: true,
        reason: 'STATUS_MAPPING_NOT_FOUND',
        heldValue: incomingStatusValue,
        scenarioCode: heldScenarioCode,
      };
      }
    }
  }

  // Unhappy 9: whatever the dealer's own status map produces for a
  // spam/junk rejection (AU008's verified pair is "Junk Lead" -> "Junk
  // Lead"), MG's Lead_Status is normalized to "Not Qualified" so MG's
  // picklist consistently reflects a dealer rejection. This only overrides
  // the value about to be written for THIS field on THIS event — it does
  // not touch integration_status_mappings, so every other status
  // translation (Happy 2/5, Unhappy 4, etc.) is unaffected. The dealer's
  // own wording is kept as rawDealerStatus and carried into this event's
  // field_changes (raw_dealer_value below) and alert reason as the
  // rejection reason, so it is never lost.
  if (isStatusSync && pathPolicy.classifyDealerStatus(rawDealerStatus)?.code === 'Unhappy 9') {
    mappedUpdate.lead_status = 'Not Qualified';
  }

  // Many MG statuses go to Fusion as one Fusion status (Q1): every worked
  // status as "Open", every lost one as "Prospect Lost". So a Fusion status
  // that is what MG's current status is already sent as is no news (Fusion
  // may echo our own PATCH), and Fusion "Open" never moves a lead MG has
  // progressed back to Not Contacted; it only moves one still waiting for
  // the dealer (Update Pending). MG keeps its status; nothing is held or
  // alerted, because nothing is wrong.
  if (
    fusionV2 &&
    isStatusSync &&
    mappedUpdate.lead_status !== undefined &&
    (
      isCurrentOutboundStatus(existingLeadRow.lead_status, rawDealerStatus, statusMappings) ||
      (
        pathPolicy.isWaitingForDealerActionStatus(mappedUpdate.lead_status) &&
        hasProgressedBeyondWaiting(existingLeadRow.lead_status)
      )
    )
  ) {
    delete mappedUpdate.lead_status;
    isStatusSync = false;
    if (Object.keys(mappedUpdate).length === 0) {
      return { skipped: true, reason: 'FUSION_STATUS_KEPT_MG_STATUS' };
    }
  }

  // A Fusion or Dealer Studio "Lost" that really moves the lead to Lost Lead closes
  // it, so MG's Enquiry Outcome becomes "Lost" too (Q29: Lost -> Lost; MG, 17 Nov
  // 2026; Dealer Studio the same, 20 Nov 2026). An outcome the lead already holds as
  // an order (Purchase, Fleet, On-Sold) is never replaced. Only when MG's lead is not
  // already Lost, so an echo or a repeat of a Lost MG already holds stays a no-change
  // (or a reason-only update). A completed test drive in the same post (Dealer
  // Studio re-posts the whole cluster; Fusion re-sends its newest test drive)
  // gives way to Lost.
  const dealerStudio = integration.crm_type === 'DEALER_STUDIO';
  if (
    (fusionV2 || dealerStudio) &&
    isStatusSync &&
    mappedUpdate.lead_status === FUSION_LOST_STATUS &&
    (mappedUpdate.enquiry_outcome === undefined ||
      mappedUpdate.enquiry_outcome === 'Test Drive') &&
    !['lost lead', 'lost'].includes(String(existingLeadRow.lead_status ?? '').trim().toLowerCase()) &&
    !FUSION_FINAL_OUTCOMES.has(String(existingLeadRow.enquiry_outcome ?? '').trim().toLowerCase())
  ) {
    mappedUpdate.enquiry_outcome = FUSION_LOST_OUTCOME;
  }

  // Dealer Studio converted / delivered (the dealer closed the enquiry) arrives as
  // Enquiry Outcome = Retail Order with no status. Read from the post itself, so a
  // repeat of it also corrects a lead an earlier post left wrong.
  //  - The outcome follows the Lead Department: Actioned for Service / Customer Care,
  //    Retail Order otherwise (closedEnquiryOutcome, 24 Nov 2026). An outcome MG
  //    already holds is not written again.
  //  - Like Fusion Won (MG, 17 Nov 2026), a dealer that closed the enquiry has worked
  //    it, so a lead MG still has waiting (Not Contacted / Update Pending) also becomes
  //    Contacted: an outcome never sits with Not Contacted (MG, 24 Nov 2026). A lead MG
  //    has already progressed keeps its own status.
  const dealerStudioClosed = dealerStudio && externalRecord[
    fieldMappings.find((m) => m.source_field === 'enquiry_outcome')?.target_field || DEALER_STUDIO_OUTCOME_TARGET
  ] === DEALER_STUDIO_SALE_OUTCOME;
  if (dealerStudioClosed) {
    const outcome = closedEnquiryOutcome(existingLeadRow);
    if (sameOutcome(existingLeadRow.enquiry_outcome, outcome)) delete mappedUpdate.enquiry_outcome;
    else mappedUpdate.enquiry_outcome = outcome;
    if (!isStatusSync && !hasProgressedBeyondWaiting(existingLeadRow.lead_status)) {
      mappedUpdate.lead_status = FUSION_WON_STATUS;
      isStatusSync = true;
    }
  }

  // A completed test drive (Dealer Studio or Fusion) means the dealer has worked the
  // lead, so a lead whose outcome is Test Drive never stays waiting for the dealer:
  // Not Contacted / Update Pending (MG's status, or the one this post maps to) becomes
  // Contacted (MG, 25 Nov 2026). A lead MG has already progressed (Follow-up, Lost
  // Lead, ...) keeps its status. Read from the post, so a repeat of it also corrects a
  // lead an earlier post left at Not Contacted.
  if (dealerStudio || integration.crm_type === 'FUSION_SD') {
    const outcomeAfter = mappedUpdate.enquiry_outcome !== undefined
      ? mappedUpdate.enquiry_outcome : existingLeadRow.enquiry_outcome;
    const statusAfter = mappedUpdate.lead_status !== undefined
      ? mappedUpdate.lead_status : existingLeadRow.lead_status;
    if (
      testDriveInPost &&
      String(outcomeAfter ?? '').trim().toLowerCase() === 'test drive' &&
      !hasProgressedBeyondWaiting(statusAfter)
    ) {
      mappedUpdate.lead_status = TEST_DRIVE_STATUS;
      isStatusSync = true;
    }
  }

  // Activity-based Follow-up 1 / 2 (Dealer Studio, MG approval 27 Nov 2026; rules in
  // dealerActivityFollowUp.js). A status the dealer really set in this post (working,
  // lost, invalid) or one the rules above set (a sale or a completed test drive moves a
  // waiting lead to Contacted) wins. Otherwise the dealer's activities move a lead MG
  // still has waiting to Follow-up 1 (first activity) or Follow-up 2 (second), and a
  // Follow-up 1 lead to Follow-up 2. Forward only: Dealer Studio re-posting its
  // unchanged "new" status never moves a Follow-up lead back to Not Contacted.
  let activityTrigger = null;
  if (dealerStudio && isDealerStudioActivityFollowUpEnabled()) {
    const postStatus = isStatusSync ? mappedUpdate.lead_status : undefined;
    const dealerSetStatus = postStatus !== undefined && !dealerActivityFollowUp.isWaitingStatus(postStatus);
    const summary = externalRecord[dealerActivityFollowUp.ACTIVITY_FOLLOW_UP];
    const target = !dealerSetStatus && summary
      ? dealerActivityFollowUp.followUpTarget(existingLeadRow.lead_status, summary.count) : null;
    if (target) {
      mappedUpdate.lead_status = target;
      isStatusSync = true;
      activityTrigger = dealerActivityFollowUp.followUpTrigger(summary, existingLeadRow.lead_status, target);
    } else if (!dealerSetStatus && postStatus !== undefined
      && dealerActivityFollowUp.isActivityFollowUpStatus(existingLeadRow.lead_status)) {
      delete mappedUpdate.lead_status;
      isStatusSync = false;
    }
  }

  // Once Unhappy 10 has raised Unattended Alert, a repeated dealer
  // acknowledgement / Not Contacted snapshot is still "no action". Daily
  // reconciliation must not roll MG backwards to Not Contacted and erase the
  // breach. A genuinely progressed status (Follow-up, Contacted, outcome,
  // etc.) is allowed through and clears the held mapping on success.
  if (
    mapping.sync_status === 'SLA_BREACH' &&
    mappedUpdate.lead_status !== undefined &&
    pathPolicy.isWaitingForDealerActionStatus(mappedUpdate.lead_status)
  ) {
    delete mappedUpdate.lead_status;
    isStatusSync = false;
    if (Object.keys(mappedUpdate).length === 0) {
      return { skipped: true, reason: 'SLA_BREACH_STILL_UNACTIONED' };
    }
  }

  if (Object.keys(mappedUpdate).length === 0 && integration.crm_type === 'DEALER_STUDIO' && !isStatusSync) {
    const dateOnly = await stampTestDriveDateOnly(catalystApp, {
      integration, mapping, externalLeadId, externalRecord, existingLeadRow, requestReference, zohoCrmService,
    });
    if (dateOnly) return dateOnly;
    return formattingOnlyDropped > 0
      ? { skipped: true, reason: 'NO_CHANGES' }
      : { skipped: true, reason: 'OUTCOME_NOT_MOVED_BACKWARDS' };
  }

  if (Object.keys(mappedUpdate).length === 0) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Webhook payload produced no mapped fields to update');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  // Never persist locally what MG's CRM cannot store. A field that lives
  // in our `leads` mirror but not in Zoho reads as a change on the next
  // syncLeads() run, which re-pushes to the dealer and restarts the loop.
  const unwritableFields = Object.keys(mappedUpdate).filter((k) => !isZohoWritableInternalField(k));
  if (unwritableFields.length > 0) {
    logger.info(
      'crmIntegrationService',
      `Dropping dealer field(s) with no MG CRM destination for lead ${mapping.zoho_lead_id}: ${unwritableFields.join(', ')}`
    );
    unwritableFields.forEach((k) => { delete mappedUpdate[k]; });
  }

  if (Object.keys(mappedUpdate).length === 0) {
    return { skipped: true, reason: 'NO_WRITABLE_FIELDS' };
  }

  const { allowed: ownedUpdate, conflicts } = pathPolicy.partitionInboundByOwnership(
    mappedUpdate,
    existingLeadRow
  );

  // Keep only true changes. This is important for generic full-record
  // webhooks: a no-op write to MG would trigger its watch channel and
  // recreate the loop even though the values did not change.
  const internalUpdate = Object.fromEntries(
    Object.entries(ownedUpdate).filter(([key, value]) =>
      String(existingLeadRow[key] ?? '') !== String(value ?? '')
    )
  );

  // Happy 2 is a status change. A dealer that re-posts its unchanged status
  // with a field edit (Dealer Studio sends the whole record every time) is
  // only a data sync, Happy 5: the status was dropped above as no change.
  if (isStatusSync && internalUpdate.lead_status === undefined) {
    isStatusSync = false;
  }

  const fieldChanges = Object.keys(internalUpdate)
    .map((key) => ({
      field: key,
      from: existingLeadRow ? (existingLeadRow[key] ?? '') : '',
      to: internalUpdate[key] ?? '',
      ...(key === 'lead_status' ? {
        raw_dealer_value: rawDealerStatus,
        dealer_changed_at: externalRecord.Modified_Time || externalRecord.modified_at || null,
        received_at: new Date().toISOString(),
        // Why an activity moved the status (trigger, activity_count, activities[]).
        ...(activityTrigger || {}),
      } : {}),
      ...(key === 'enquiry_outcome' && fusionDealerStatus ? {
        raw_dealer_value: fusionDealerStatus,
        received_at: new Date().toISOString(),
      } : {}),
    }))
    .filter((change) => String(change.from) !== String(change.to));

  if (conflicts.length > 0) {
    const safeConflicts = conflicts.map(({ field, mgValue, dealerValue }) => ({
      field,
      from: pathPolicy.maskSensitiveValue(field, mgValue),
      to: pathPolicy.maskSensitiveValue(field, dealerValue),
      decision: 'MG value retained; dealer value held by ownership policy',
    }));
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'OWNERSHIP_CONFLICT',
      request_reference: requestReference,
      field_changes: JSON.stringify(safeConflicts),
    }, {
      scenarioCode: 'Unhappy 6',
      notify: mapping.last_error !== 'OWNERSHIP_CONFLICT',
      leadRow: existingLeadRow,
      reason: `Dealer attempted to change MG-owned field(s): ${conflicts.map((item) => item.field).join(', ')}`,
    });
  }

  if (Object.keys(internalUpdate).length === 0) {
    if (conflicts.length > 0) {
      await markMappingHeld(catalystApp, mapping.ROWID, 'OWNERSHIP_CONFLICT');
      return { skipped: true, held: true, reason: 'OWNERSHIP_CONFLICT', scenarioCode: 'Unhappy 6' };
    }
    // Already Lost in MG, and Fusion sends Lost again with a (new or
    // corrected) reason: the reason is still written, and only the reason.
    // The status, the mirror and the echo marker are left as they are, so
    // nothing is sent back to the dealer.
    const lostOnly = mappedUpdate.lead_status === 'Lost Lead'
      ? fusionLostReasonFields(externalRecord?.[FUSION_LOST_DETAIL]) : {};
    if (Object.keys(lostOnly).length > 0) {
      await zohoCrmService.updateOemLead(mapping.zoho_lead_id, lostOnly);
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'SUCCESS',
        request_reference: requestReference,
        field_changes: JSON.stringify([lostReasonChange(externalRecord[FUSION_LOST_DETAIL], lostOnly)]),
      }, { scenarioCode: 'Happy 2', leadRow: existingLeadRow });
      return { ok: true, reason: 'LOST_REASON_UPDATED', zohoLeadId: mapping.zoho_lead_id };
    }
    const dateOnly = await stampTestDriveDateOnly(catalystApp, {
      integration, mapping, externalLeadId, externalRecord, existingLeadRow, requestReference, zohoCrmService,
    });
    if (dateOnly) return dateOnly;
    return { skipped: true, reason: 'NO_CHANGES' };
  }

  // ECHO GUARD (inbound). Compare the post-update internal business
  // state—not the dealer's transport envelope—with the last outbound
  // fingerprint. Both directions now hash the same field names/values.
  const projectedFingerprint = leadFingerprintService.computeProjectedInboundFingerprint(
    existingLeadRow,
    internalUpdate,
    fieldMappings
  );
  if (
    mapping.last_sync_direction === 'ZOHO_TO_EXTERNAL_CRM' &&
    mapping.last_sync_source_hash === projectedFingerprint
  ) {
    logger.info(
      'crmIntegrationService',
      `Inbound echo suppressed for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}) — identical to the state we just pushed.`
    );
    return { skipped: true, reason: 'ECHO_SUPPRESSED_INBOUND' };
  }

  const zohoApiFields = {
    ...toZohoApiFields(internalUpdate),
    // A replayed event dates the action when it happened, not when it is
    // processed (OEM review 4.2).
    ...(await leadActivityDateFields(zohoCrmService, mapping.zoho_lead_id, internalUpdate, inboundEventTime(externalRecord) || new Date(), {
      // When the dealer's test drive actually happened, if the webhook said.
      testDriveAt: pathPolicy.parseTimestamp(externalRecord?.[TEST_DRIVE_AT]),
      // Dealer Studio: a Completed test drive in the post dates it whatever the outcome.
      testDriveCompleted: integration.crm_type === 'DEALER_STUDIO' && externalRecord?.[TEST_DRIVE_COMPLETED] === true,
      // An activity that moved the lead on: the First Action Date is its day.
      firstActionAt: activityTrigger
        ? pathPolicy.parseTimestamp(externalRecord[dealerActivityFollowUp.ACTIVITY_FOLLOW_UP]?.first?.at) : null,
    })),
    ...(internalUpdate.lead_status === 'Lost Lead' ? fusionLostReasonFields(externalRecord?.[FUSION_LOST_DETAIL]) : {}),
  };
  if (zohoApiFields.Reason_for_Lost) fieldChanges.push(lostReasonChange(externalRecord[FUSION_LOST_DETAIL], zohoApiFields));
  if (integration.crm_type === 'DEALER_STUDIO' && zohoApiFields.Test_Drive_Date) {
    fieldChanges.push(testDriveDateChange(zohoApiFields.Test_Drive_Date));
  }

  // Tracked separately from the try/catch below: MG's live Zoho record is
  // the system of record, and once updateOemLead() resolves, that write
  // genuinely happened. A failure in either of the two LOCAL bookkeeping
  // writes that follow (the leads-table mirror, or the lead_integrations
  // mapping row) must never be reported as "MG CRM could not be updated"
  // — that was a real bug: the single catch below used to treat every
  // exception from this whole block identically, so a transient local
  // datastore blip right after a successful MG write produced a false
  // Unhappy 4 "Transport failure" alert and left the record queued for
  // replay under a factually wrong reason.
  
  let mgWriteSucceeded = false;

  try {
    await zohoCrmService.updateOemLead(mapping.zoho_lead_id, zohoApiFields);
    mgWriteSucceeded = true;

    const localLeadRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(mapping.zoho_lead_id)}' LIMIT 1`
    );
    if (localLeadRows.length > 0) {
      await catalystApp.datastore().table(LEADS_TABLE).updateRow({
        ROWID: localLeadRows[0][LEADS_TABLE].ROWID,
        ...internalUpdate,
        last_synced_at: toCatalystDateTime(),
      });
    }

    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mapping.ROWID,
      last_synced_at: toCatalystDateTime(),
      // KEEP_OUTBOUND_RETRY_ON_INBOUND (Q33): an MG change still waiting for
      // its outbound retry is not in the dealer's record, so the mapping keeps
      // its retry state, and no echo marker is written: the retry must send
      // MG's state, not be skipped as an echo of the dealer's.
      ...(keepsPendingOutboundRetry(mapping) ? {} : {
        // The accepted fields were applied, so the record is in sync. A held
        // protected field (Unhappy 6) is recorded in last_error so its alert
        // is not repeated, without marking the whole record as held.
        sync_status: 'SYNCED',
        last_sync_direction: 'EXTERNAL_CRM_TO_ZOHO',
        // Same canonical internal-state fingerprint the outbound side
        // computes, so the outbound echo guard can recognise this state.
        last_sync_source_hash: leadFingerprintService.computeProjectedInboundFingerprint(
          existingLeadRow, internalUpdate, fieldMappings
        ),
        last_error: conflicts.length > 0 ? 'OWNERSHIP_CONFLICT' : '',
      }),
    });
    // A dealer change reached MG: the dealer acted (Batch 7), at the event's time.
    await stampDealerActionClock(catalystApp, mapping.ROWID, inboundEventTime(externalRecord) || new Date());

    // FUSION_CHANGES_ONLY_PATCH (Batch 10, field ownership): Fusion already
    // holds what the dealer just changed, so record it as sent; a later MG
    // edit of another field then does not re-send it over the dealer's value.
    if (sentPayloadSnapshot.usesChangesOnlyPatch(integration)) {
      await recordDealerChangeAsSent(
        catalystApp, integration, mapping, { ...existingLeadRow, ...internalUpdate }, internalUpdate, fieldMappings, statusMappings
      );
    }

    // Always record what WAS applied (Happy 2 / Happy 5), even when the same
    // dealer edit also touched a protected field — that part is its own
    // Unhappy 6 entry above. Previously a mixed edit logged only the
    // Unhappy 6, so the synchronised fields never reached the timeline.
    {
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'SUCCESS',
        request_reference: requestReference,
        field_changes: fieldChanges.length > 0 ? JSON.stringify(fieldChanges) : null,
      }, {
        isStatusSync,
        leadStatusValue: internalUpdate.lead_status,
        rawDealerStatus,
        notify: pathPolicy.classifyDealerStatus(rawDealerStatus)?.code === 'Unhappy 9',
        leadRow: existingLeadRow,
        reason: pathPolicy.classifyDealerStatus(rawDealerStatus)?.code === 'Unhappy 9'
          ? `Dealer classified the enquiry as "${rawDealerStatus}"; MG status set to "Not Qualified".`
          : undefined,
      });
    }

    // In-app notification for admins: which dealer changed which lead, and
    // exactly what changed (status and any other field). Never allowed to
    // fail the sync itself.
    try {
      const note = buildLeadChangeNotification({
        dealerCode: integration.dealer_code,
        leadRow: existingLeadRow,
        fieldChanges,
      });
      if (note) {
        await notifyAdmins(catalystApp, {
          ...note,
          relatedLeadId: existingLeadRow?.ROWID,
          relatedDealerCode: integration.dealer_code,
        });
      }
    } catch (notifyErr) {
      logger.error('crmIntegrationService', `Change notification failed for lead ${mapping.zoho_lead_id}`, notifyErr);
    }

    return {
      ok: true,
      zohoLeadId: mapping.zoho_lead_id,
      scenarioCode: isStatusSync ? (pathPolicy.classifyDealerStatus(rawDealerStatus)?.code || 'Happy 2') : 'Happy 5',
      conflicts,
    };
  } catch (err) {
    // Transport (MG unreachable, token, rate limit, 5xx) is retried by
    // the replay sweep; validation (MG refused the values) is held for
    // correction. The register requires the reason to say which.
    //
    // mgWriteSucceeded distinguishes a THIRD case this single catch used
    // to conflate with the other two: updateOemLead() already succeeded
    // (MG's live record is correct) and the exception came from the
    // local leads-table mirror or lead_integrations bookkeeping instead.
    // That must never be logged/alerted as "MG CRM could not be updated"
    // — it wasn't. Still safe to let it flow through the same retry path
    // below: replayInboundLead re-fetches the dealer's CURRENT record
    // rather than resending this payload, and re-applying the same
    // already-correct values to MG again is a no-op, not a risk.
    const category = mgWriteSucceeded
      ? 'LOCAL_BOOKKEEPING'
      : (err.writeBackCategory === 'VALIDATION' ? 'VALIDATION' : 'TRANSPORT');
    const failureKey = `MG_WRITE_BACK_FAILED:${category}`;
    if (!replay) {
      const dealerValues = Object.entries(internalUpdate)
        .map(([key, value]) => `${key}="${pathPolicy.maskSensitiveValue(key, value)}"`)
        .join(', ');
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'FAILED',
        error_message: `${failureKey}: ${err.message || 'ZOHO_UPDATE_FAILED'}`.slice(0, 500),
        request_reference: requestReference,
        field_changes: fieldChanges.length > 0 ? JSON.stringify(fieldChanges) : null,
      }, {
        scenarioCode: 'Unhappy 4',
        scenarioMessage: category === 'VALIDATION'
          ? 'Validation failure at MG — dealer update refused by MG CRM; held for correction'
          : category === 'LOCAL_BOOKKEEPING'
          ? 'MG CRM was updated successfully, but the local Lead Exchange record failed to sync afterward; retrying automatically'
          : 'Transport failure — MG CRM could not be updated; retrying automatically',
        notify: mapping.last_error !== failureKey,
        leadRow: existingLeadRow,
        reason: category === 'LOCAL_BOOKKEEPING'
          ? `MG CRM was updated successfully (${dealerValues}), but recording that locally failed: ${err.message || 'local bookkeeping write failed.'}`
          : `${category === 'VALIDATION' ? 'Validation' : 'Transport'} failure writing dealer update to MG (${dealerValues}): ${err.message || 'MG CRM write-back failed.'}`,
      });
      try {
        await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
          ROWID: mapping.ROWID,
          last_error: failureKey,
          last_attempted_at: toCatalystDateTime(),
        });
      } catch (markErr) {
        logger.error('crmIntegrationService', `Failed to record write-back failure on mapping ${mapping.ROWID}`, markErr);
      }
    }
    const wrapped = new Error(err.message);
    wrapped.code = 'ZOHO_UPDATE_FAILED';
    wrapped.writeBackCategory = category;
    throw wrapped;
  }
}


// webhook_events column sizes (live, 13 Oct 2026).
const MAX_DEDUPE_KEY_LENGTH = 100;
const MAX_EVENT_ID_LENGTH = 150;
// How long one delivery may take before a repeat of it is processed again
// (Batch 6). Longer than any single inbound attempt.
const WEBHOOK_EVENT_LEASE_SECONDS = 120;

function usesInboundEventStore(integration) {
  return integration?.crm_type === 'FUSION_SD' && isInboundEventStoreEnabled();
}

// An event id too long for dedupe_key is replaced by its hash, so the row
// still inserts and a repeat of the same id is still caught.
function webhookDedupeKey(integration, eventId) {
  const key = `${integration.ROWID}:${eventId || crypto.randomUUID()}`;
  if (key.length <= MAX_DEDUPE_KEY_LENGTH) return key;
  return `${integration.ROWID}:sha256:${crypto.createHash('sha256').update(String(eventId)).digest('hex')}`;
}

function leaseUntil(now = Date.now()) {
  return toCatalystDateTime(new Date(now + WEBHOOK_EVENT_LEASE_SECONDS * 1000));
}

function isDuplicateConstraintError(err) {
  const message = (err.message || '').toLowerCase();
  return message.includes('unique') || message.includes('duplicate') || err.code === 'DUPLICATE_DATA';
}

/**
 * Batch 6 (INBOUND_EVENT_STORE, Fusion SD only): the columns that make an
 * event durable. With FUSION_INBOUND_V2 only the fields replay needs are
 * stored (no customer details); a payload too large for its column is left
 * out (the event keeps its lease, but cannot be replayed). Null when the
 * payload cannot be encrypted, in which case the event is recorded as before
 * rather than refused.
 */
// webhook_events.payload_encrypted is a Text column (10,000 characters).
const MAX_STORED_PAYLOAD_LENGTH = 10000;
// What replay needs from a Fusion body when FUSION_INBOUND_V2 translates it:
// only the status comes back to MG (Q16), so nothing else is stored. Fusion
// also names the status enquiryStatus and the id leadId (28 Oct 2026).
const FUSION_REPLAY_FIELDS = ['lead_id', 'leadId', 'dealer_id', 'status', 'enquiryStatus', 'pushed_at', 'lostReason', 'lostSubReason'];

// Version of the stored copy: 2 also keeps the dealer's permitted field edits
// (OEM review 4.3), so an edit-only event can be replayed. Version 1 copies
// (status fields only) are still read.
const STORED_PAYLOAD_VERSION = 2;

function readPath(body, path) {
  if (Object.prototype.hasOwnProperty.call(body, path)) return { found: true, value: body[path], flat: true };
  let current = body;
  for (const part of String(path).split('.')) {
    if (current === null || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, part)) return { found: false };
    current = current[part];
  }
  return { found: true, value: current, flat: false };
}

function writePath(target, path, value) {
  const parts = String(path).split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (!current[part] || typeof current[part] !== 'object') current[part] = {};
    current = current[part];
  }
  current[parts.at(-1)] = value;
}

/**
 * The dotted paths of the field edits this Fusion dealer may send back
 * (FUSION_INBOUND_EDIT_FIELDS, as the dealer's own map names them). These are
 * kept in the stored copy beside the status fields.
 */
async function storedEditPaths(catalystApp, integration) {
  if (integration?.crm_type !== 'FUSION_SD' || !isFusionInboundV2Enabled()) return [];
  try {
    const editable = new Set(getFusionInboundEditFields());
    const mappings = await getFieldMappings(catalystApp, integration.ROWID);
    return mappings.filter((m) => editable.has(m.source_field) && m.target_field).map((m) => m.target_field);
  } catch (err) {
    logger.error('crmIntegrationService', `Could not read the editable fields of integration ${integration.ROWID}; the event is stored with its status fields only`, err);
    return [];
  }
}

function payloadToStore(integration, rawBody, editPaths = []) {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  if (!isFusionInboundV2Enabled()) return text;
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return text;
    // Any other status-like field is kept too, so a renamed status can still
    // be replayed once it is read (28 Oct 2026).
    const stored = Object.fromEntries(
      Object.keys(body)
        .filter((field) => FUSION_REPLAY_FIELDS.includes(field) || /status/i.test(field))
        .map((field) => [field, body[field]])
    );
    // The permitted field edits, at the same paths, so replay reads them as
    // the live webhook does. Nothing else of the body is kept.
    for (const path of editPaths) {
      const found = readPath(body, path);
      if (!found.found) continue;
      if (found.flat) stored[path] = found.value;
      else writePath(stored, path, found.value);
    }
    stored._store_version = STORED_PAYLOAD_VERSION;
    return JSON.stringify(stored);
  } catch {
    return text;
  }
}

function durableEventColumns(integration, rawBody, externalLeadId, editPaths = []) {
  try {
    const encrypted = integrationAuthService.encrypt(payloadToStore(integration, rawBody, editPaths));
    if (encrypted.length > MAX_STORED_PAYLOAD_LENGTH) {
      logger.info(
        'crmIntegrationService',
        `Webhook payload for integration ${integration.ROWID} is too large to store; recorded without it (not replayable)`
      );
    }
    return {
      payload_encrypted: encrypted.length <= MAX_STORED_PAYLOAD_LENGTH ? encrypted : null,
      external_lead_id: externalLeadId ? String(externalLeadId).slice(0, 255) : null,
      attempt_count: 1,
      lease_until: leaseUntil(),
    };
  } catch (err) {
    logger.error('crmIntegrationService', `Webhook payload for integration ${integration.ROWID} could not be encrypted; recorded without it`, err);
    return null;
  }
}

// Catalyst datetime columns written by toCatalystDateTime() are UTC.
function parseUtcDateTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(String(value || '').trim());
  if (!match) return null;
  const parsed = Date.parse(`${match[1]}T${match[2]}Z`);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Batch 6, audit C4: a repeat of an event id is a true duplicate only when the
 * first delivery SUCCEEDED. One still being processed (RECEIVED under a live
 * lease) is "in progress". One that FAILED, was held (PENDING) or was
 * abandoned (RECEIVED, lease expired: the instance died) is processed again
 * under a new lease, so it is never acknowledged without being done.
 */
async function claimRepeatedWebhookEvent(catalystApp, dedupeKey, durable = true) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${WEBHOOK_EVENTS_TABLE} WHERE dedupe_key = '${safeQuoteForZcql(dedupeKey)}' LIMIT 1`
  );
  const existing = rows.length > 0 ? rows[0][WEBHOOK_EVENTS_TABLE] : null;
  if (!existing) throw new Error('Duplicate webhook could not be read; redelivery required');
  if (existing.processing_status === 'SUCCESS') {
    logger.info('crmIntegrationService', `Duplicate webhook event detected (dedupe_key=${dedupeKey})`);
    return { isDuplicate: true };
  }
  const receivedAt = parseUtcDateTime(existing.received_at);
  const leaseEnds = durable ? parseUtcDateTime(existing.lease_until)
    : (receivedAt === null ? null : receivedAt + WEBHOOK_EVENT_LEASE_SECONDS * 1000);
  if (existing.processing_status === 'RECEIVED' && leaseEnds !== null && leaseEnds > Date.now()) {
    logger.info('crmIntegrationService', `Webhook event still in progress (dedupe_key=${dedupeKey})`);
    return { isDuplicate: true, inProgress: true };
  }
  await catalystApp.datastore().table(WEBHOOK_EVENTS_TABLE).updateRow({
    ROWID: existing.ROWID,
    processing_status: 'RECEIVED',
    ...(durable ? {
      attempt_count: (Number(existing.attempt_count) || 1) + 1,
      lease_until: leaseUntil(),
    } : { received_at: toCatalystDateTime() }),
  });
  logger.info(
    'crmIntegrationService',
    `Webhook event ${dedupeKey} was ${existing.processing_status}; processing it again`
  );
  return {
    isDuplicate: false, eventRowId: existing.ROWID, reprocessed: true,
    ...(durable ? { replayable: Boolean(existing.payload_encrypted) } : {}),
  };
}

async function checkAndRecordWebhookEvent(catalystApp, integration, rawBody, eventId, { externalLeadId = null } = {}) {
  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');

  // Only a provider-issued event id is safe for event-level dedupe. Zoho
  // notifications can contain only record id + affected field names, so
  // two legitimate status changes seconds apart have byte-identical bodies.
  // Hashing those bodies as a permanent key dropped the later change. When
  // no event id exists, process the event and rely on state fingerprints /
  // no-change detection for idempotency rather than risk data loss.
  const dedupeKey = webhookDedupeKey(integration, eventId);
  const row = {
    integration_id: integration.ROWID,
    dealer_code: integration.dealer_code,
    event_id: eventId ? String(eventId).slice(0, MAX_EVENT_ID_LENGTH) : null,
    payload_hash: payloadHash,
    dedupe_key: dedupeKey, // NEW — the column with the unique constraint
    processing_status: 'RECEIVED',
    received_at: toCatalystDateTime(),
  };
  const table = catalystApp.datastore().table(WEBHOOK_EVENTS_TABLE);

  // `replayable` (OEM review 4.3): null when this dealer does not use the
  // event store; otherwise whether a decryptable copy was stored, so the route
  // never acknowledges deferred work it could not recover.
  const storeRequired = usesInboundEventStore(integration);
  const durable = storeRequired
    ? durableEventColumns(integration, rawBody, externalLeadId, await storedEditPaths(catalystApp, integration))
    : null;
  if (durable) {
    try {
      const inserted = await table.insertRow({ ...row, ...durable });
      return { isDuplicate: false, eventRowId: inserted.ROWID, replayable: Boolean(durable.payload_encrypted) };
    } catch (err) {
      if (isDuplicateConstraintError(err)) {
        return claimRepeatedWebhookEvent(catalystApp, dedupeKey);
      }
      // Most likely the Batch 6 columns have not been created yet.
      logger.error(
        'crmIntegrationService',
        `Could not store webhook payload for integration ${integration.ROWID}; recorded without it. Add the Batch 6 webhook_events columns.`,
        err
      );
    }
  }

  try {
    const inserted = await table.insertRow(row);
    return { isDuplicate: false, eventRowId: inserted.ROWID, replayable: storeRequired ? false : null };
  } catch (err) {
    if (isDuplicateConstraintError(err)) {
      const repeated = await claimRepeatedWebhookEvent(catalystApp, dedupeKey, false);
      return storeRequired && repeated && !('replayable' in repeated) ? { ...repeated, replayable: false } : repeated;
    }

    throw err;
  }
}

async function markWebhookEventStatus(catalystApp, eventRowId, status, errorMessage) {
  const update = {
    ROWID: eventRowId,
    processing_status: status,
    processed_at: toCatalystDateTime(),
  };
  if (errorMessage) update.error_message = String(errorMessage).slice(0, 500);
  await catalystApp.datastore().table(WEBHOOK_EVENTS_TABLE).updateRow(update);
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
    setDealerStudioClaimRetryDelays: (delays) => { DEALER_STUDIO_CLAIM_RETRY_DELAYS_MS = delays; },
  },
};
