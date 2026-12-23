'use strict';

const REQUIRED_VARS = [
  'ZOHO_CLIENT_ID',
  'ZOHO_CLIENT_SECRET',
  'ZOHO_REFRESH_TOKEN',
  'ZOHO_API_DOMAIN',
  'ZOHO_ACCOUNTS_DOMAIN',
  'ZOHO_WEBHOOK_TOKEN'
];

function getZohoConfig() {
  const missing = REQUIRED_VARS.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
      `Set these in Catalyst Console → mg_motors_au_function → Environment Variables.`
    );
  }

  return {
    clientId: process.env.ZOHO_CLIENT_ID,
    clientSecret: process.env.ZOHO_CLIENT_SECRET,
    refreshToken: process.env.ZOHO_REFRESH_TOKEN,
    apiDomain: process.env.ZOHO_API_DOMAIN,
    accountsDomain: process.env.ZOHO_ACCOUNTS_DOMAIN,
    webhookToken: process.env.ZOHO_WEBHOOK_TOKEN,
  };
}

/**
 * PUBLIC_FUNCTION_BASE_URL: this project's own deployed function URL, e.g.
 * https://<project-domain>/server/mg_motors_au_function (no trailing slash).
 * Zoho watch channels deliver notifications to URLs built from it. There is
 * deliberately NO built-in fallback: a hardcoded default once pointed the MG
 * project's OEM channel at the trial project, which rejected every MG
 * notification with 401 while MG received none. Missing or malformed throws
 * before anything is registered or deregistered.
 */
function getPublicFunctionBaseUrl() {
  const raw = String(process.env.PUBLIC_FUNCTION_BASE_URL || '').trim();
  const invalid = (detail) => Object.assign(new Error(
    `PUBLIC_FUNCTION_BASE_URL ${detail}. Set it in Catalyst Console → mg_motors_au_function → ` +
    'Environment Variables (and catalyst-config.json) to this project\'s function URL.'
  ), { code: 'PUBLIC_FUNCTION_BASE_URL_INVALID' });
  if (!raw) throw invalid('is not set');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw invalid('is not a valid URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw invalid('must be a plain https URL with no credentials, query or fragment');
  }
  return url.toString().replace(/\/+$/, '');
}

function boundedMinutes(name, fallback, min, max) {
  const value = Number(String(process.env[name] ?? '').trim());
  if (!Number.isFinite(value) || String(process.env[name] ?? '').trim() === '') return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * OEM watch channel lifetime management (OEM review 4.6). The channel is renewed
 * by the frequent fast-recover run once less than OEM_WATCH_RENEW_BEFORE_MINUTES
 * of its life remains (default 360, 60-1200), so a missed or failed daily run
 * cannot leave a gap. Below OEM_WATCH_EXPIRY_ALERT_MINUTES (default 120, 15-600)
 * an alert is raised. Read on every call.
 */
function getOemWatchLifetimeConfig() {
  return {
    renewBeforeMinutes: boundedMinutes('OEM_WATCH_RENEW_BEFORE_MINUTES', 360, 60, 1200),
    alertBelowMinutes: boundedMinutes('OEM_WATCH_EXPIRY_ALERT_MINUTES', 120, 15, 600),
  };
}

/**
 * INBOUND_STALE_EVENT_GUARD (default on; 'false' turns it off): an inbound dealer
 * event older than the last one applied to the same lead is not applied (OEM
 * review 4.2). Needs lead_integrations.last_inbound_event_at; without that
 * column it does nothing. Read on every call.
 */
function isInboundStaleEventGuardEnabled() {
  return String(process.env.INBOUND_STALE_EVENT_GUARD ?? '').trim().toLowerCase() !== 'false';
}

/**
 * Optional lower bound (ISO 8601, e.g. 2026-10-08T00:00:00+11:00) on the OEM
 * lead Created_Time that lead sync pulls. MG's OEM org holds ~72k historical
 * leads that must not be mirrored or pushed to dealers; unset means "all
 * leads". Returns a Date or null.
 */
function getLeadSyncSince() {
  const raw = (process.env.LEAD_SYNC_SINCE || '').trim();
  if (!raw) return null;
  const since = new Date(raw);
  if (Number.isNaN(since.getTime())) {
    throw new Error(`Invalid LEAD_SYNC_SINCE "${raw}" — expected an ISO 8601 date/time`);
  }
  return since;
}

/**
 * Kept as a SEPARATE function from getZohoConfig() deliberately — this
 * key is only needed by integrationAuthService.js when a dealer's
 * EXTERNAL_CRM integration actually saves/reads a credential. Bundling
 * it into REQUIRED_VARS above would mean every existing Zoho sync call
 * (which has nothing to do with dealer CRM integrations) starts failing
 * for shops that haven't set this var yet.
 *
 * Must be 32 raw bytes, base64-encoded, e.g. generated once via:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 * and stored in Catalyst Console → mg_motors_au_function → Environment
 * Variables as INTEGRATION_CREDENTIALS_KEY.
 */
function getIntegrationCredentialsKey() {
  const key = process.env.INTEGRATION_CREDENTIALS_KEY;
  if (!key) {
    throw new Error(
      'Missing required environment variable: INTEGRATION_CREDENTIALS_KEY. ' +
      'Set this in Catalyst Console → mg_motors_au_function → Environment Variables ' +
      '(32 random bytes, base64-encoded).'
    );
  }
  return key;
}

/**
 * Not added to REQUIRED_VARS / not throwing when missing — the AI
 * assistant routes already degrade gracefully (a clear "not configured"
 * error response) when these are absent, unlike Zoho config which every
 * sync call depends on.
 *
 * Names/casing here MUST match catalyst-config.json exactly
 * (`gemini_api_key`, `Sarvam_api_key`) — process.env keys are
 * case-sensitive, and a mismatch here previously made the AI assistant
 * 500 on every request despite the keys being configured.
 */
function getAiAssistantConfig() {
  return {
    geminiApiKey: process.env.gemini_api_key,
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
    sarvamApiKey: process.env.Sarvam_api_key,
  };
}

/**
 * Optional shared inbound-webhook secret for dealers whose CRM cannot hold a
 * per-dealer secret from this app (e.g. Fusion SD). It applies ONLY to the
 * dealer codes listed in FUSION_WEBHOOK_DEALER_CODES (comma-separated), and is
 * accepted in addition to the dealer's own secret. Unset = feature off.
 */
function getDealerStudioWebhookSecret() {
  return (process.env.DEALER_STUDIO_WEBHOOK_SECRET || '').trim();
}

/**
 * AUTOPLAY_WEBHOOK_SECRET: one token for every AutoPlay dealer's return updates
 * (sent as X-Webhook-Token, or used as the HMAC key of X-Signature), accepted
 * alongside the dealer's own WEBHOOK_SECRET. Applies to AUTOPLAY integrations
 * only. Unset = only per-dealer secrets.
 */
function getAutoPlayWebhookSecret() {
  return (process.env.AUTOPLAY_WEBHOOK_SECRET || '').trim();
}

/**
 * INDIQATOR_WEBHOOK_SECRET: one token for every Indiqator dealer's return
 * updates (sent as X-Webhook-Token, or used as the HMAC key of X-Signature),
 * accepted alongside the dealer's own WEBHOOK_SECRET. Applies to INDIQATOR
 * integrations only. Unset = only per-dealer secrets.
 */
function getIndiqatorWebhookSecret() {
  return (process.env.INDIQATOR_WEBHOOK_SECRET || '').trim();
}

/**
 * DIGITAL_DEALER_WEBHOOK_SECRET: one token for every Digital Dealer (Metis CRM)
 * dealer's return updates (sent as X-Webhook-Token or X-API-Key, or used as the
 * HMAC key of X-Signature), accepted alongside the dealer's own WEBHOOK_SECRET.
 * Applies to DIGITAL_DEALER integrations only. Unset = only per-dealer secrets.
 */
function getDigitalDealerWebhookSecret() {
  return (process.env.DIGITAL_DEALER_WEBHOOK_SECRET || '').trim();
}

function getSharedWebhookConfig() {
  const secret = (process.env.FUSION_WEBHOOK_SECRET || '').trim();
  const dealerCodes = new Set(
    (process.env.FUSION_WEBHOOK_DEALER_CODES || '')
      .split(',')
      .map((code) => code.trim().toLowerCase())
      .filter(Boolean)
  );
  return { secret, dealerCodes };
}

/**
 * FUSION_UNSIGNED_WEBHOOK_DEALER_CODES (comma-separated MG dealer codes, or `*`
 * for every Fusion SD dealer): Fusion SD dealers whose webhooks are accepted
 * WITHOUT a signature (MG decision, 20 Nov 2026: first Hillcrest 411802 and
 * Indooroopilly 406802, then all Fusion dealers). Their posts are not checked
 * against any secret, so anyone who knows the dealer's URL can post for it.
 * A Fusion dealer not covered must still sign. Lowercased; read on every call.
 */
function getFusionUnsignedWebhookDealerCodes() {
  return new Set(
    (process.env.FUSION_UNSIGNED_WEBHOOK_DEALER_CODES || '')
      .split(',')
      .map((code) => code.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Outbound retry and escalation switches (FUSION_REMEDIATION_PLAN.md,
 * Batch 3). Read on every call. Retry classification remains opt-in;
 * fast recovery honors due times by default:
 *   OUTBOUND_RETRY_POLICY         'classified' retries only TRANSIENT/LOCAL
 *                                 failures, with capped exponential backoff
 *                                 and the dealer's Retry-After; AUTH and
 *                                 PERMANENT failures, and retries past the
 *                                 limits below, stop as RETRY_EXHAUSTED.
 *                                 Anything else (default): every failure is
 *                                 retried at OUTBOUND_RETRY_INTERVAL_MINUTES,
 *                                 without limit.
 *   OUTBOUND_RETRY_MAX_ATTEMPTS   classified only; default 10.
 *   OUTBOUND_RETRY_MAX_AGE_HOURS  classified only; default 48.
 *   FAST_RECOVER_HONOUR_SCHEDULE  default true: /cron/fast-recover waits for
 *                                 next_retry_at; explicit false is the
 *                                 legacy operational override.
 *   ESCALATION_TRANSIENT_ONLY     'true': only TRANSIENT failures of leads the
 *                                 dealer has not received escalate to Dealer
 *                                 Unavailable.
 */
function getOutboundRetryConfig() {
  const positiveNumber = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const isOn = (name) => String(process.env[name] || '').trim().toLowerCase() === 'true';
  return {
    classified: String(process.env.OUTBOUND_RETRY_POLICY || '').trim().toLowerCase() === 'classified',
    maxAttempts: Math.floor(positiveNumber('OUTBOUND_RETRY_MAX_ATTEMPTS', 10)),
    maxAgeHours: positiveNumber('OUTBOUND_RETRY_MAX_AGE_HOURS', 48),
    fastRecoverHonourSchedule: String(process.env.FAST_RECOVER_HONOUR_SCHEDULE ?? 'true').trim().toLowerCase() !== 'false',
    escalationTransientOnly: isOn('ESCALATION_TRANSIENT_ONLY'),
  };
}

/**
 * LEAD_NAME_PARTS=true: the lead sync also stores MG's First_Name and
 * Last_Name in the `leads` table's first_name / last_name columns, so Fusion
 * gets the customer's first and last name separately (Q2, Batch 4). Add both
 * columns (text) in the Catalyst console BEFORE setting this, or every lead
 * write fails. Unset: nothing new is stored and Fusion gets the full name as
 * its first name, as before. Read on every call.
 */
function isLeadNamePartsEnabled() {
  return String(process.env.LEAD_NAME_PARTS || '').trim().toLowerCase() === 'true';
}

/**
 * FUSION_INBOUND_V2=true turns on Fusion SD's Standard Webhooks receiver
 * (FUSION_REMEDIATION_PLAN.md, Batch 5): the signed-webhook check and the
 * translation of Fusion's flat lead body. Fusion SD dealers only. Unset keeps
 * today's inbound path. Read on every call.
 */
function isFusionInboundV2Enabled() {
  return String(process.env.FUSION_INBOUND_V2 || '').trim().toLowerCase() === 'true';
}

/**
 * INBOUND_EVENT_STORE=true stores each Fusion SD webhook, encrypted, before
 * it is processed, so a failed or interrupted event can be processed again
 * and a held one replayed (FUSION_REMEDIATION_PLAN.md, Batch 6; Q22: Fusion
 * SD only). Needs the webhook_events columns payload_encrypted,
 * external_lead_id, attempt_count and lease_until; until they exist events
 * are recorded as before. Read on every call.
 */
function isInboundEventStoreEnabled() {
  return String(process.env.INBOUND_EVENT_STORE || '').trim().toLowerCase() === 'true';
}

/**
 * Dealer Studio updates that cannot be applied at once are kept, encrypted, in
 * webhook_events and replayed (dealerStudioHeldUpdates.js; 23 Dec 2026). On
 * unless DEALER_STUDIO_HELD_UPDATE_STORE=false. Read on every call.
 */
function isDealerStudioHeldUpdateStoreEnabled() {
  return String(process.env.DEALER_STUDIO_HELD_UPDATE_STORE || '').trim().toLowerCase() !== 'false';
}

/**
 * WEBHOOK_EVENT_RETENTION_DAYS: SUCCESS webhook_events rows older than this
 * many days are deleted (FUSION_REMEDIATION_PLAN.md, Batch 6, audit S9).
 * Unset, or not a positive whole number, keeps every row (Q23). Read on
 * every call.
 */
function getWebhookEventRetentionDays() {
  const text = String(process.env.WEBHOOK_EVENT_RETENTION_DAYS || '').trim();
  if (!/^\d+$/.test(text)) return null;
  const days = Number(text);
  return days > 0 ? days : null;
}

/**
 * SLA_DEALER_ACTION_CLOCK=true runs the dealer-action SLA (Unhappy 10) from
 * lead_integrations.last_dealer_action_at (first delivery, then each dealer
 * change applied to MG) instead of last_synced_at, which MG's own updates
 * and retries also rewrite (FUSION_REMEDIATION_PLAN.md, Batch 7, Q25). Add
 * the column first. Read on every call.
 */
function isSlaDealerActionClockEnabled() {
  return String(process.env.SLA_DEALER_ACTION_CLOCK || '').trim().toLowerCase() === 'true';
}

/**
 * ZOHO_API_TIMEOUT_MS bounds every call to MG's Zoho CRM (and its token
 * endpoint), in milliseconds (FUSION_REMEDIATION_PLAN.md, Batch 8, Q30;
 * suggested 15000). Unset, or not a positive whole number, means no timeout,
 * as before. Read on every call.
 */
function getZohoApiTimeoutMs() {
  const text = String(process.env.ZOHO_API_TIMEOUT_MS || '').trim();
  if (!/^\d+$/.test(text)) return undefined;
  const ms = Number(text);
  return ms > 0 ? ms : undefined;
}

/** The axios option for getZohoApiTimeoutMs(): `{ timeout }`, or nothing. */
function zohoTimeoutOption() {
  const timeout = getZohoApiTimeoutMs();
  return timeout ? { timeout } : {};
}

/**
 * Fusion SD request budget (FUSION_REMEDIATION_PLAN.md, Batch 8, audit S1):
 * FUSION_RATE_BUDGET=true turns it on (default off). Each Fusion integration
 * then sends at most FUSION_RATE_LIMIT_PER_MINUTE (default 300, Fusion's
 * documented limit) x FUSION_RATE_HEADROOM (default 0.8) requests a minute,
 * and waits out a 429's Retry-After. Read on every call.
 */
function getFusionRateBudgetConfig() {
  const limit = Number(String(process.env.FUSION_RATE_LIMIT_PER_MINUTE || '').trim());
  const headroom = Number(String(process.env.FUSION_RATE_HEADROOM || '').trim());
  return {
    enabled: String(process.env.FUSION_RATE_BUDGET || '').trim().toLowerCase() === 'true',
    limitPerMinute: Number.isInteger(limit) && limit > 0 ? limit : 300,
    headroom: headroom > 0 && headroom <= 1 ? headroom : 0.8,
  };
}

/**
 * CRM_API_PER_DEALER_LIMIT caps how many CRM calls one dealer integration can
 * have in flight, within its crm_type's pool (FUSION_REMEDIATION_PLAN.md,
 * Batch 8). Unset, or not a positive whole number, means no per-dealer cap,
 * as before. Read when a dealer's limiter is first created.
 */
function getCrmApiPerDealerLimit() {
  const text = String(process.env.CRM_API_PER_DEALER_LIMIT || '').trim();
  if (!/^\d+$/.test(text)) return null;
  const limit = Number(text);
  return limit > 0 ? limit : null;
}

/**
 * CRON_WORK_BUDGET_MS: once this long has passed since a cron request began,
 * the outbound retry, inbound replay and reconciliation sweeps start no new
 * work; the rest waits for the next run (FUSION_REMEDIATION_PLAN.md, Batch 8,
 * audit S3; suggested 25000 under Advanced I/O's 30 s limit). Unset, or not a
 * positive whole number, means no budget, as before. Read on every call.
 */
function getCronWorkBudgetMs() {
  const text = String(process.env.CRON_WORK_BUDGET_MS || '').trim();
  if (!/^\d+$/.test(text)) return null;
  const ms = Number(text);
  return ms > 0 ? ms : null;
}

/**
 * SYNC_CLAIM_FAIL_CLOSED=true: when a lead's sync claim cannot be stored, the
 * sync is deferred (outbound to the retry sweep, inbound to the replay sweep)
 * instead of running without duplicate protection, and the lead is re-read
 * under its claim before its payload is built (FUSION_REMEDIATION_PLAN.md,
 * Batch 8, audit S4). Enabled by default; an explicit false retains the
 * legacy operational override. Deployments must have the unique claims table.
 */
function isSyncClaimFailClosed() {
  return String(process.env.SYNC_CLAIM_FAIL_CLOSED ?? 'true').trim().toLowerCase() !== 'false';
}

/**
 * DURABLE_SYNC_CHECKPOINT=true: the incremental lead sync resumes from the
 * latest clean Incremental run however long ago it was, instead of looking
 * only at the latest 20 runs and otherwise falling back 24 hours
 * (FUSION_REMEDIATION_PLAN.md, Batch 9a, audit S11). Read on every call.
 */
function isDurableSyncCheckpointEnabled() {
  return String(process.env.DURABLE_SYNC_CHECKPOINT || '').trim().toLowerCase() === 'true';
}

/**
 * A sweep or sync run reads each dealer's field
 * and status mappings once instead of once per lead (FUSION_REMEDIATION_PLAN
 * .md, Batch 9a, audit S6). Enabled by default to avoid repeated datastore
 * reads; MAPPING_CACHE_PER_RUN=false restores uncached reads. The cache
 * expires with the run, so later runs and standalone webhooks read fresh.
 */
function isMappingCachePerRunEnabled() {
  return String(process.env.MAPPING_CACHE_PER_RUN ?? 'true').trim().toLowerCase() !== 'false';
}

/**
 * FULL_SYNC_STRICT_SNAPSHOT=true: the full lead sync stops when its local
 * lead snapshot may be cut off (it reached its row bound), instead of
 * treating every lead past the bound as new, and a snapshot that cannot be
 * read is recorded as a Failed sync run (FUSION_REMEDIATION_PLAN.md, Batch
 * 9a, audit S5). Read on every call.
 */
function isFullSyncStrictSnapshotEnabled() {
  return String(process.env.FULL_SYNC_STRICT_SNAPSHOT || '').trim().toLowerCase() === 'true';
}

/**
 * FUSION_CHANGES_ONLY_PATCH=true: a Fusion SD update sends only the fields
 * that changed since the last payload sent (kept, encrypted, in
 * lead_integrations.last_sent_payload), and a dealer change applied to MG
 * updates that snapshot, so an MG edit never re-sends a status over the
 * dealer's own (FUSION_REMEDIATION_PLAN.md, Batch 10). Add the column first.
 * Read on every call.
 */
function isFusionChangesOnlyPatchEnabled() {
  return String(process.env.FUSION_CHANGES_ONLY_PATCH || '').trim().toLowerCase() === 'true';
}

/**
 * KEEP_OUTBOUND_RETRY_ON_INBOUND=true: a dealer update applied to MG keeps a
 * pending outbound retry (the mapping stays FAILED, FAILED_CRITICAL or
 * RETRY_EXHAUSTED, and no echo marker is written), so MG's own undelivered
 * change still reaches the dealer (FUSION_REMEDIATION_PLAN.md, Q33). Every
 * CRM type. Unset keeps today's behaviour. Read on every call.
 */
function isKeepOutboundRetryOnInboundEnabled() {
  return String(process.env.KEEP_OUTBOUND_RETRY_ON_INBOUND || '').trim().toLowerCase() === 'true';
}

/**
 * FUSION_TOKEN_RETRY=true: when Fusion SD's OAuth token endpoint gives no
 * answer at all (a timeout or a dropped connection), the token call is tried
 * once more before the send fails. An answer from Fusion (wrong keys, 5xx) is
 * never retried. No lead data has been sent at that point, so a retry cannot
 * create a duplicate (MG_Motor_AU_Technical_Audit_Handover.md §7: the first
 * call after an idle spell timed out, logging Unhappy 1 before Happy 4).
 * Unset keeps today's single attempt. Read on every call.
 */
function isFusionTokenRetryEnabled() {
  return String(process.env.FUSION_TOKEN_RETRY || '').trim().toLowerCase() === 'true';
}

/**
 * FUSION_TOKEN_TIMEOUT_MS: timeout of each Fusion SD token call, in
 * milliseconds. Unset, or not a positive whole number, means 10000, as before.
 * Read on every call.
 */
function getFusionTokenTimeoutMs() {
  const text = String(process.env.FUSION_TOKEN_TIMEOUT_MS || '').trim();
  if (!/^\d+$/.test(text)) return 10000;
  const ms = Number(text);
  return ms > 0 ? ms : 10000;
}

/**
 * FUSION_REQUEST_TIMEOUT_MS: how long a lead create or update waits for Fusion SD's
 * answer, in milliseconds. Unset, or not a positive whole number, means 20000
 * (it was a fixed 10000 until 10 Nov 2026; Fusion is sometimes slow to answer, and
 * a send that gets no answer is recorded as Unhappy 1 and retried). Read on every call.
 */
function getFusionRequestTimeoutMs() {
  const text = String(process.env.FUSION_REQUEST_TIMEOUT_MS || '').trim();
  if (!/^\d+$/.test(text)) return 20000;
  const ms = Number(text);
  return ms > 0 ? ms : 20000;
}

/**
 * DEALER_LIST_CACHE_SECONDS: how long GET /admin/dealers may reuse its last answer
 * in a function instance's memory. Unset, or not a whole number, means 60; 0 turns
 * the cache off. Read on every call.
 */
/**
 * SKIP_EMPTY_WEBHOOK_SYNC_LOG: a webhook sync that changed nothing (mostly the echo of
 * MG's own write-back) writes no sync_logs row. Unset means on; "false" brings the row back.
 */
function isSkipEmptyWebhookSyncLogEnabled() {
  return String(process.env.SKIP_EMPTY_WEBHOOK_SYNC_LOG ?? '').trim().toLowerCase() !== 'false';
}

/**
 * PAUSE_AUTH_FAILED_RETRIES: the outbound retry sweep does not re-send a lead whose last
 * failure was AUTHENTICATION_FAILED while its dealer integration has not been edited since
 * that failure (retrying with the same bad credentials can only fail again). Saving the
 * integration, or the daily webhook renewal that touches it, lets the lead be retried once
 * more. Unset means on; "false" restores the old retry-every-interval behaviour. Manual
 * retries from the admin page are not affected.
 */
function isPauseAuthFailedRetriesEnabled() {
  return String(process.env.PAUSE_AUTH_FAILED_RETRIES ?? '').trim().toLowerCase() !== 'false';
}

/**
 * Dealer Unavailable daily reminder (MG weekly meeting, 15 Dec 2026): one email a
 * day, sent with the daily error report, listing every enquiry still marked Dealer
 * Unavailable. DEALER_UNAVAILABLE_REMINDER=false turns it off (unset means on).
 * Recipients: DEALER_UNAVAILABLE_REMINDER_TO_EMAILS, else DAILY_ERROR_REPORT_TO_EMAILS.
 */
/**
 * Email-notification adapter (DealerSocket / AutoGate / Voyager investigation,
 * Dec 2026). EMAIL_NOTIFICATION_ADAPTER=true opens POST /webhooks/email/:dealerCode,
 * which reads notifications in SHADOW mode only (nothing is written to MG).
 * EMAIL_INBOUND_SECRET is the shared secret the inbound-mail provider sends in the
 * X-Email-Inbound-Secret header. Unset: the route answers 404.
 */
function getEmailNotificationAdapterConfig() {
  const secret = String(process.env.EMAIL_INBOUND_SECRET ?? '').trim();
  return {
    enabled: String(process.env.EMAIL_NOTIFICATION_ADAPTER ?? '').trim().toLowerCase() === 'true' && secret.length >= 16,
    secret,
  };
}

function getDealerUnavailableReminderConfig() {
  const own = String(process.env.DEALER_UNAVAILABLE_REMINDER_TO_EMAILS ?? '').trim();
  return {
    enabled: String(process.env.DEALER_UNAVAILABLE_REMINDER ?? '').trim().toLowerCase() !== 'false',
    recipientEnv: own ? 'DEALER_UNAVAILABLE_REMINDER_TO_EMAILS' : 'DAILY_ERROR_REPORT_TO_EMAILS',
  };
}

/** LEAD_FACETS_CACHE_SECONDS: how long the Lead Exchange filter data is reused (default 60, 0 off). */
function getLeadFacetsCacheSeconds() {
  const text = String(process.env.LEAD_FACETS_CACHE_SECONDS ?? '').trim();
  return /^\d+$/.test(text) ? Number(text) : 60;
}

function getDealerListCacheSeconds() {
  const text = String(process.env.DEALER_LIST_CACHE_SECONDS ?? '').trim();
  return /^\d+$/.test(text) ? Number(text) : 60;
}

/**
 * INBOUND_REPLAY_IDLE_SKIP_MINUTES: after an inbound replay sweep that did nothing,
 * the next sweeps on that instance skip the full read of held rows while two cheap
 * checks (held-row count, latest status-mapping change) are unchanged and no
 * backoff or retention time has arrived, for at most this many minutes. Unset, or
 * not a whole number, means 30; 0 turns it off. Read on every call.
 */
function getInboundReplayIdleSkipMinutes() {
  const text = String(process.env.INBOUND_REPLAY_IDLE_SKIP_MINUTES ?? '').trim();
  return /^\d+$/.test(text) ? Number(text) : 30;
}

/**
 * FUSION_INBOUND_EDIT_FIELDS: the MG fields a Fusion SD webhook may edit, as a
 * comma-separated list of MG field names (the mapping's source_field). Unset means
 * first_name, last_name and postcode. "none" turns field edits off (status only, as
 * before). Email and phone are left out because MG owns them (DEALER_PROTECTED_FIELDS:
 * a dealer change is held as Unhappy 6), phone also differs only in formatting; model
 * and enquiry fields carry Fusion's own wording; consent is MG's. Name them here to
 * allow them. Read on every call.
 */
const DEFAULT_FUSION_INBOUND_EDIT_FIELDS = ['first_name', 'last_name', 'postcode'];
function getFusionInboundEditFields() {
  const text = String(process.env.FUSION_INBOUND_EDIT_FIELDS ?? '').trim();
  if (!text) return DEFAULT_FUSION_INBOUND_EDIT_FIELDS;
  if (text.toLowerCase() === 'none') return [];
  return text.split(',').map((name) => name.trim()).filter(Boolean);
}

/**
 * USAGE_LOG: each request writes one `[usage]` log line with its Data Store
 * operation counts, CRM calls and token refreshes, and every log line carries
 * the request's id (COST_OPTIMIZATION_PLAN.md, Batch 1). Logging only, no
 * behaviour change. On unless set to false. Read on every request.
 */
function isUsageLogEnabled() {
  return String(process.env.USAGE_LOG || '').trim().toLowerCase() !== 'false';
}

/** Hourly usage totals in cost_usage_hourly (usageRollup.js). Default on; needs USAGE_LOG on too. */
function isUsageRollupEnabled() {
  return isUsageLogEnabled() && String(process.env.USAGE_ROLLUP || '').trim().toLowerCase() !== 'false';
}

/**
 * Access key for the internal cost page (/internal/cost). Unset means the
 * page and its data endpoint answer 404. Not a Catalyst user login: anyone
 * with the key can read the usage totals (counts and route names only).
 */
function getCostDashboardKey() {
  return String(process.env.COST_DASHBOARD_KEY || '').trim() || null;
}

/**
 * DEALER_STUDIO_NEW_LEADS_ONLY (default on): a Dealer Studio dealer only receives
 * leads created at MG on or after the day that dealer was connected (its
 * integration row's creation time). Leads the dealer had before that are never
 * created in Dealer Studio: skipped with no alert and no retry. A lead already
 * pushed keeps syncing its updates.
 * Set to false | off | no | 0 to push every lead, old ones too. Read on every call.
 */
function isDealerStudioNewLeadsOnly() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.DEALER_STUDIO_NEW_LEADS_ONLY || '').trim().toLowerCase());
}

/**
 * FUSION_SD_NEW_LEADS_ONLY (default on): same rule as Dealer Studio for Fusion SD
 * dealers. A dealer only receives leads created at MG on or after the moment its
 * integration was connected; earlier leads are skipped with no alert and no retry,
 * and a lead already pushed keeps syncing updates. false | off | no | 0 pushes all.
 */
function isFusionSdNewLeadsOnly() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.FUSION_SD_NEW_LEADS_ONLY || '').trim().toLowerCase());
}

/**
 * AUTOPLAY_NEW_LEADS_ONLY (default on): same rule as Dealer Studio and Fusion SD
 * for AutoPlay dealers: only leads created at MG after the dealer was connected
 * are created in AutoPlay. false | off | no | 0 pushes all.
 */
function isAutoPlayNewLeadsOnly() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.AUTOPLAY_NEW_LEADS_ONLY || '').trim().toLowerCase());
}

/**
 * INDIQATOR_NEW_LEADS_ONLY (default on): same rule for Indiqator dealers: only
 * leads created at MG after the dealer was connected are created in Indiqator.
 * false | off | no | 0 pushes all.
 */
function isIndiqatorNewLeadsOnly() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.INDIQATOR_NEW_LEADS_ONLY || '').trim().toLowerCase());
}

/**
 * STAR_AUTO_NEW_LEADS_ONLY (default on): same rule for Star Auto dealers: only
 * leads created at MG after the dealer was connected are created at Star Auto.
 * false | off | no | 0 pushes all.
 */
function isStarAutoNewLeadsOnly() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.STAR_AUTO_NEW_LEADS_ONLY || '').trim().toLowerCase());
}

/**
 * DIGITAL_DEALER_NEW_LEADS_ONLY (default on): same rule for Digital Dealer (Metis
 * CRM) dealers: only leads created at MG after the dealer was connected are
 * created at Digital Dealer. false | off | no | 0 pushes all.
 */
function isDigitalDealerNewLeadsOnly() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.DIGITAL_DEALER_NEW_LEADS_ONLY || '').trim().toLowerCase());
}

/**
 * STAR_AUTO_SIGN_REQUESTS (default on): every Star Auto request with a body
 * carries X-Signature, Base64 HMAC-SHA256 of the body keyed with the dealer's
 * Star Auto API key (optional in Star Auto's API, checked when sent).
 * false | off | no | 0 sends the API key alone.
 */
function isStarAutoSigningEnabled() {
  return !['false', 'off', 'no', '0'].includes(String(process.env.STAR_AUTO_SIGN_REQUESTS || '').trim().toLowerCase());
}

/**
 * DEALER_STUDIO_ACTIVITY_FOLLOWUP (default off): a Dealer Studio dealer's activities
 * (calls, SMS, emails, notes) move a lead MG still has as Not Contacted to Follow-up 1
 * on the first activity and Follow-up 2 on the second (see
 * services/integrations/dealerActivityFollowUp.js). true | on | yes | 1 turns it on.
 * Read on every call.
 */
function isDealerStudioActivityFollowUpEnabled() {
  return ['true', 'on', 'yes', '1'].includes(String(process.env.DEALER_STUDIO_ACTIVITY_FOLLOWUP || '').trim().toLowerCase());
}

/**
 * PROJECT_TIMEZONE: the IANA timezone the Catalyst project (Console > Settings >
 * General) displays its system columns in (CREATEDTIME / MODIFIEDTIME). The code
 * reads those as wall-clock strings, so it must know the zone. Defaults to
 * Asia/Kolkata (the original project); the MG project runs on Australia/Sydney.
 * An unknown zone name falls back to the default rather than breaking every date.
 */
const DEFAULT_PROJECT_TIMEZONE = 'Asia/Kolkata';
function getProjectTimezone() {
  const raw = String(process.env.PROJECT_TIMEZONE || '').trim();
  if (!raw) return DEFAULT_PROJECT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: raw });
    return raw;
  } catch (err) {
    return DEFAULT_PROJECT_TIMEZONE;
  }
}

module.exports = {
  getProjectTimezone,
  isDealerStudioNewLeadsOnly,
  isDealerStudioActivityFollowUpEnabled,
  isFusionSdNewLeadsOnly,
  isAutoPlayNewLeadsOnly,
  isIndiqatorNewLeadsOnly,
  isStarAutoNewLeadsOnly,
  isStarAutoSigningEnabled,
  isDigitalDealerNewLeadsOnly,
  getZohoConfig,
  getPublicFunctionBaseUrl,
  getOemWatchLifetimeConfig,
  isInboundStaleEventGuardEnabled,
  getIntegrationCredentialsKey,
  getAiAssistantConfig,
  getLeadSyncSince,
  getSharedWebhookConfig,
  getFusionUnsignedWebhookDealerCodes,
  getDealerStudioWebhookSecret,
  getAutoPlayWebhookSecret,
  getIndiqatorWebhookSecret,
  getDigitalDealerWebhookSecret,
  getOutboundRetryConfig,
  isLeadNamePartsEnabled,
  isFusionInboundV2Enabled,
  isInboundEventStoreEnabled,
  isDealerStudioHeldUpdateStoreEnabled,
  getWebhookEventRetentionDays,
  isSlaDealerActionClockEnabled,
  getZohoApiTimeoutMs,
  zohoTimeoutOption,
  getFusionRateBudgetConfig,
  getCrmApiPerDealerLimit,
  getCronWorkBudgetMs,
  isSyncClaimFailClosed,
  isDurableSyncCheckpointEnabled,
  isMappingCachePerRunEnabled,
  isFullSyncStrictSnapshotEnabled,
  isFusionChangesOnlyPatchEnabled,
  isKeepOutboundRetryOnInboundEnabled,
  isFusionTokenRetryEnabled,
  getFusionTokenTimeoutMs,
  getFusionRequestTimeoutMs,
  getDealerListCacheSeconds,
  getLeadFacetsCacheSeconds,
  isSkipEmptyWebhookSyncLogEnabled,
  isPauseAuthFailedRetriesEnabled,
  getDealerUnavailableReminderConfig,
  getEmailNotificationAdapterConfig,
  getInboundReplayIdleSkipMinutes,
  getFusionInboundEditFields,
  isUsageLogEnabled,
  isUsageRollupEnabled,
  getCostDashboardKey,
};
