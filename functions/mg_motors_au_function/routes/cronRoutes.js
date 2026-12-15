'use strict';

const express = require('express');
const catalyst = require('zcatalyst-sdk-node');
const {
  registerWatchChannels, registerDealerWatchChannel, isDealerWatchEligible, ensureOemWatchChannelFresh,
} = require('../services/zohoWebhookService');
const crmIntegrationService = require('../services/integrations/crmIntegrationService');
const outboundRetryScheduler = require('../services/integrations/outboundRetryScheduler'); // NEW
const inboundReplayScheduler = require('../services/integrations/inboundReplayScheduler');
const slaMonitorService = require('../services/integrations/slaMonitorService');
const dealerReconciliationService = require('../services/integrations/dealerReconciliationService');
const { backfillOemReferences } = require('../services/integrations/oemReferenceBackfillService');
const { backfillDealerStudioLostOutcome } = require('../services/integrations/lostOutcomeBackfillService');
const { backfillTestDriveContacted } = require('../services/integrations/testDriveStatusBackfillService');
const { backfillActivityFollowUps } = require('../services/integrations/activityFollowUpBackfillService');
const { backfillFusionPendingLost } = require('../services/integrations/pendingLostBackfillService');
const { backfillPendingOutcome } = require('../services/integrations/pendingOutcomeBackfillService');
const { backfillNotQualifiedOutcome } = require('../services/integrations/notQualifiedOutcomeBackfillService');
const { sendTestLead } = require('../services/integrations/testLeadService');
const dailyErrorReportService = require('../services/integrations/dailyErrorReportService');
const dealerUnavailableReminderService = require('../services/integrations/dealerUnavailableReminderService');
const webhookEventRetention = require('../services/integrations/webhookEventRetention');
const logger = require('../utils/logger');
const usageContext = require('../services/usageContext');
const integrationAlertService = require('../services/integrations/integrationAlertService');
const integrationAlertBatchService = require('../services/integrations/integrationAlertBatchService');
const alertContext = require('../services/integrations/alertContext');
const { syncModifiedLeads } = require('../services/leadSyncService');
const dealerSyncService = require('../services/dealerSyncService');
const dashboardStats = require('../services/dashboardStatsService');
const { getOutboundRetryConfig, getCronWorkBudgetMs } = require('../config/env');

// CRON_WORK_BUDGET_MS (Batch 8, S3): when set, sweeps start no new work after
// this moment; unset, no deadline (undefined), as before.
function workDeadline(startedAt) {
  const budget = getCronWorkBudgetMs();
  return budget ? startedAt + budget : undefined;
}

// The sweep option for that deadline: `{ deadline }`, or nothing at all.
function deadlineOption(deadline) {
  return deadline ? { deadline } : {};
}

// Background sweeps: alerts they raise are recorded but not emailed (see
// alertContext.js). The daily report and test alert are not wrapped.
function backgroundRun(req, res, next) {
  alertContext.runInBackground(next);
}

// Unhappy 11 edge case (c): "the reconciliation job itself fails → alert;
// a silent reconciliation failure hides every other gap."
async function alertReconciliationFailure(catalystApp, err) {
  try {
    await integrationAlertService.notifyScenario(catalystApp, {
      scenarioCode: 'Unhappy 11',
      scenarioMessage: 'Reconciliation job failed',
      priority: 'P2',
      reason: `The dealer reconciliation run did not complete: ${err.message}. Mismatches cannot be detected until it runs.`,
    });
  } catch (alertErr) {
    logger.error('cronRoutes', 'Could not send reconciliation-failure alert', alertErr);
  }
}

// Raised by the fast-recover OEM channel check when the OEM watch channel is
// about to lapse and could not be renewed (OEM review 4.6). notifyScenario
// de-duplicates repeats of the same cause.
async function alertOemWatchChannel(catalystApp, { remainingMinutes, reason }) {
  try {
    await integrationAlertService.notifyScenario(catalystApp, {
      scenarioCode: 'Unhappy 11',
      scenarioMessage: 'OEM watch channel needs attention',
      priority: 'P1',
      reason: `The OEM CRM watch channel ${remainingMinutes === null ? 'has no recorded expiry' : (remainingMinutes <= 0 ? 'has expired' : `expires in ${remainingMinutes} minutes`)} and could not be renewed: ${reason}. OEM changes arrive only through the polling sweep until it is renewed.`,
    });
  } catch (alertErr) {
    logger.error('cronRoutes', 'Could not send OEM watch channel alert', alertErr);
  }
}

// Reconciliation is I/O heavy (one dealer round trip per record), so inside
// the 2-minute fast-recovery pass it runs once per RECONCILE_EVERY_MINUTES
// window rather than on every call. Default: once a day, the register's
// minimum. The cron fires every 2 minutes, so a window of <2 minutes past
// each interval boundary matches exactly one run.
// Floor of 60 minutes: every run reads each dealer record once, so a
// 2-minute window cost ~43k dealer API credits a day against a 53k quota.
const MIN_RECONCILE_EVERY_MINUTES = 60;
const RECONCILE_EVERY_MINUTES = (() => {
  const configured = Number(process.env.RECONCILE_EVERY_MINUTES);
  return Number.isFinite(configured) && configured > 0
    ? Math.max(configured, MIN_RECONCILE_EVERY_MINUTES)
    : 24 * 60;
})();

function isReconciliationDue(now = new Date()) {
  const minutes = Math.floor(now.getTime() / 60000);
  return minutes % RECONCILE_EVERY_MINUTES < 2;
}

// Same formula/pattern as dealerReconciliationService.js's
// RECONCILE_CONCURRENCY and outboundRetryScheduler.js's
// OUTBOUND_RETRY_CONCURRENCY: each dealer webhook renewal costs a real
// Zoho API round trip (deregister + register), and /cron/renew-dealer-webhooks
// previously processed every ZOHO_CRM dealer fully serially — the same
// unbounded-execution-time risk those two schedulers were already fixed
// for, at a comparable (or larger) record count once there are 200+
// dealers. No record cap is added here — only concurrency — since,
// unlike a retry/reconciliation sweep where a leftover candidate is
// safely picked up next sweep, skipping a dealer's renewal here could
// mean its webhook channel silently expires with nothing left to retry
// it; every matching dealer must still be renewed on every run, just
// bounded in how many run at once.
const DEALER_WEBHOOK_RENEWAL_CONCURRENCY = (() => {
  const configured = Number(process.env.DEALER_WEBHOOK_RENEWAL_CONCURRENCY);
  return Number.isFinite(configured) && configured >= 1 ? Math.min(configured, 10) : 6;
})();

// Time the fast-recover request aims to finish within (Catalyst documents 30 s
// for Advanced I/O functions). Every stage shares this start-based deadline.
const FAST_RECOVER_BUDGET_MS = 25000;

const router = express.Router();

// Protected by a shared secret (Catalyst env var CRON_SECRET), NOT user auth —
// Catalyst Cron calls this directly with no session/cookie, so it must be
// mounted BEFORE the currentUser auth middleware in app.js.
router.post('/cron/renew-webhook', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const result = await registerWatchChannels(catalystApp);
    logger.info('cronRoutes', 'Webhook channel renewed via cron', result);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Cron webhook renewal failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// Recovery for missed/failed Lead webhooks: re-reads only the OEM leads modified
// since the last clean run (Zoho If-Modified-Since). Schedule alongside the
// other sweeps; a quiet period costs one 304 call and writes no sync_logs row.
router.post('/cron/sync-modified-leads', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const result = await syncModifiedLeads(catalystApp, { triggeredBy: 'Cron' });
    usageContext.annotateSweepOutcome(result);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Cron sync-modified-leads failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// One-off, idempotent backfill of the OEM reference fields (Dealer_CRM_ID,
// Middleware_ID) for leads delivered before those fields existed. Writes ONLY
// those two OEM fields: it never pushes to a dealer or changes a status. Call
// it repeatedly with the returned `nextAfterRowId` until `done` is true.
// Body (all optional): { dealerCodes: ['406802', ...], afterRowId, limit, dryRun }.
// One-off (MG, 1 Dec 2026): delivered leads with no Enquiry Outcome get "Outcome
// Pending", as new deliveries now do. Paged: repeat with nextAfterRowId until
// done. Body: { dryRun, limit, afterRowId, dealerCodes }. Run with dryRun first.
router.post('/cron/backfill-pending-outcome', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillPendingOutcome(catalystApp, {
      dealerCodes: body.dealerCodes,
      afterRowId: body.afterRowId,
      limit: body.limit,
      dryRun: body.dryRun === true,
      deadline: Date.now() + 20000,
    });
    logger.info('cronRoutes', 'Pending outcome backfill page', {
      scanned: result.scanned, updated: result.updated, alreadySet: result.alreadySet,
      notInMg: result.notInMg, failed: result.failed, dryRun: result.dryRun,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Pending outcome backfill failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/cron/backfill-oem-references', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillOemReferences(catalystApp, {
      dealerCodes: body.dealerCodes,
      afterRowId: body.afterRowId,
      limit: body.limit,
      dryRun: body.dryRun === true,
      deadline: Date.now() + 20000,
    });
    logger.info('cronRoutes', 'OEM reference backfill page', {
      scanned: result.scanned, updated: result.updated, failed: result.failed, dryRun: result.dryRun,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'OEM reference backfill failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// One-off, idempotent: Dealer Studio leads MG holds as Lost get Enquiry_Outcome =
// Lost (re-checked live in the OEM CRM first; order outcomes are never replaced).
// Writes only that OEM field and its mirror. Body (optional): { dealerCodes, dryRun }.
router.post('/cron/backfill-dealer-studio-lost-outcome', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillDealerStudioLostOutcome(catalystApp, {
      dealerCodes: body.dealerCodes,
      dryRun: body.dryRun === true,
    });
    logger.info('cronRoutes', 'Dealer Studio Lost outcome backfill', {
      dryRun: result.dryRun, candidates: result.candidates,
      updated: result.updated.length, skipped: result.skipped.length, failed: result.failed.length,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Dealer Studio Lost outcome backfill failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// One-off, idempotent (MG, 15 Dec 2026): leads MG holds as Not Qualified get
// Enquiry_Outcome = Lost and the Closed Date (Sold_Date) of the day they became Not
// Qualified (re-checked live in the OEM CRM; order outcomes and existing dates are
// never replaced; duplicates left out). Paged: repeat with nextAfterRowId until
// done. Body (optional): { dryRun, limit, afterRowId, dealerCodes }. Dry run first.
router.post('/cron/backfill-not-qualified-outcome', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillNotQualifiedOutcome(catalystApp, {
      dealerCodes: body.dealerCodes,
      afterRowId: body.afterRowId,
      limit: body.limit,
      dryRun: body.dryRun === true,
      deadline: Date.now() + 20000,
    });
    logger.info('cronRoutes', 'Not Qualified outcome backfill page', {
      dryRun: result.dryRun, scanned: result.scanned, updated: result.updated.length,
      skipped: result.skipped.length, failed: result.failed.length, done: result.done,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Not Qualified outcome backfill failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// One-off, idempotent: Dealer Studio / Fusion leads with Enquiry_Outcome = Test Drive
// that MG still has waiting (Not Contacted / Update Pending) become Contacted
// (re-checked live in the OEM CRM first; a progressed status is never replaced).
// Writes only Lead_Status and its mirror. Body (optional): { dealerCodes, dryRun }.
router.post('/cron/backfill-test-drive-contacted', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillTestDriveContacted(catalystApp, {
      dealerCodes: body.dealerCodes,
      dryRun: body.dryRun === true,
    });
    logger.info('cronRoutes', 'Test Drive -> Contacted backfill', {
      dryRun: result.dryRun, candidates: result.candidates,
      updated: result.updated.length, skipped: result.skipped.length, failed: result.failed.length,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Test Drive -> Contacted backfill failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// One-off, idempotent: Dealer Studio leads whose dealer already logged activities
// but which MG still holds as Not Contacted (or Follow-up 1 with 2+ activities) move
// to Follow-up 1 / 2 (live OEM status re-checked first; never a progressed status).
// Goes through the inbound path, so the timeline shows the triggering activity.
// Needs DEALER_STUDIO_ACTIVITY_FOLLOWUP on unless dryRun.
// Body (optional): { dealerCodes, dryRun, limit (default 50, max 200; re-run for the rest) }.
router.post('/cron/backfill-activity-follow-ups', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillActivityFollowUps(catalystApp, {
      dealerCodes: body.dealerCodes,
      dryRun: body.dryRun === true,
      limit: body.limit,
    });
    logger.info('cronRoutes', 'Activity Follow-up backfill', {
      dryRun: result.dryRun, candidates: result.candidates, updated: result.updated.length,
      skipped: result.skipped.length, failed: result.failed.length, remaining: result.remaining,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Activity Follow-up backfill failed', err);
    res.status(err.code === 'FEATURE_DISABLED' ? 409 : 502).json({ success: false, error: err.message });
  }
});

// One-off: Fusion pendingLost webhooks held as unmapped before pendingLost meant
// Lost (30 Nov 2026) are applied now, through the Fusion inbound path, to leads MG
// still has waiting (live OEM status re-checked first); their held rows are closed.
// Body (optional): { dryRun, limit (default 50, max 200; re-run for the rest) }.
router.post('/cron/backfill-fusion-pending-lost', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await backfillFusionPendingLost(catalystApp, { dryRun: body.dryRun === true, limit: body.limit });
    logger.info('cronRoutes', 'Fusion pendingLost backfill', {
      dryRun: result.dryRun, candidates: result.candidates, updated: result.updated.length,
      skipped: result.skipped.length, failed: result.failed.length, remaining: result.remaining,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Fusion pendingLost backfill failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

// Sends ONE FI Digital test lead per dealer through its real CRM connection
// (adapter, mapping, credentials) to prove the connection end to end. Writes
// nothing to leads, lead_integrations or MG's CRM; one TEST_LEAD log row per
// dealer. Body: { dealerCodes: ['279501', ...] (at most 10), firstName?, lastName? }
// (name defaults to "FI Digital Test Lead"; email and mobile are unique per lead).
router.post('/cron/send-test-lead', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  const codes = Array.isArray(req.body?.dealerCodes)
    ? [...new Set(req.body.dealerCodes.map((code) => String(code).trim()).filter((code) => /^[A-Za-z0-9_-]{1,20}$/.test(code)))]
    : [];
  if (codes.length === 0 || codes.length > 10) {
    return res.status(400).json({ success: false, error: 'Send 1 to 10 dealerCodes' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const results = [];
    const names = { firstName: req.body?.firstName, lastName: req.body?.lastName };
    for (const code of codes) results.push(await sendTestLead(catalystApp, code, names));
    res.status(200).json({ success: true, results });
  } catch (err) {
    logger.error('cronRoutes', 'Test lead send failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/cron/renew-dealer-webhooks', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    // Read completely in ordered pages: a bare SELECT silently stops at 300
    // rows, which would leave any dealer beyond that without a webhook renewal.
    const integrations = await dashboardStats.selectEveryRow(
      catalystApp,
      'dealer_integrations',
      "WHERE integration_type = 'EXTERNAL_CRM' AND crm_type = 'ZOHO_CRM'",
      'ORDER BY ROWID ASC',
      5000
    );

    const results = [];
    const renewOne = async (integration) => {
      try {
        if (!isDealerWatchEligible(integration)) return;
        const dealer = await crmIntegrationService.findDealerByCode(catalystApp, integration.dealer_code);
        if (!dealer || dealer.sync_status === 'Removed') return;
        results.push(await registerDealerWatchChannel(catalystApp, integration));
      } catch (err) {
        logger.error('cronRoutes', `Dealer watch renewal failed for ${integration.dealer_code}`, err);
        results.push({ dealerCode: integration.dealer_code, error: err.message });
      }
    };

    // Bounded concurrency, same chunked-Promise.all shape already used by
    // dealerReconciliationService.js/outboundRetryScheduler.js: dealers
    // within one batch renew in parallel, the next batch only starts once
    // the current one fully settles — one slow/failing dealer can block
    // at most DEALER_WEBHOOK_RENEWAL_CONCURRENCY dealers, never the whole
    // run, and every dealer in `integrations` is still processed exactly
    // as before (same selection, same per-dealer logic, same error
    // handling) — only the execution shape changed.
    for (let index = 0; index < integrations.length; index += DEALER_WEBHOOK_RENEWAL_CONCURRENCY) {
      await Promise.all(integrations.slice(index, index + DEALER_WEBHOOK_RENEWAL_CONCURRENCY).map(renewOne));
    }

    res.status(200).json({ success: true, results });
  } catch (err) {
    logger.error('cronRoutes', 'Dealer webhook cron failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

/**
 * NEW — re-attempts every lead currently stuck FAILED/FAILED_CRITICAL
 * in lead_integrations whose next_retry_at has passed. This is what
 * makes Unhappy 1 → Unhappy 3 escalation (and retries in general)
 * happen on a schedule instead of only when an admin clicks Retry.
 * See services/integrations/outboundRetryScheduler.js for the sweep
 * itself and crmIntegrationService.js for the classification/bookkeeping
 * it triggers on each lead it retries.
 */
router.post('/cron/retry-outbound-syncs', backgroundRun, async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const results = await outboundRetryScheduler.runOutboundRetrySweep(catalystApp, deadlineOption(workDeadline(Date.now())));
    logger.info('cronRoutes', 'Outbound retry sweep completed via cron', results);
    usageContext.annotateSweepOutcome(results);
    res.status(200).json({ success: true, results });
  } catch (err) {
    logger.error('cronRoutes', 'Outbound retry sweep cron failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

/**
 * Happy 4 fast recovery.
 *
 * Runs the same outbound sweep as /cron/retry-outbound-syncs but ignores
 * each lead's next_retry_at, so leads that failed during a dealer outage go
 * out as soon as the connection is back rather than waiting out their
 * individual back-off. Intended to be scheduled every couple of minutes,
 * alongside — not instead of — the ordinary paced sweep, which is left
 * exactly as it was.
 *
 * Safe to run often: a lead that is still broken simply fails again and is
 * re-counted, and one that is held by policy (validation, consent, echo) is
 * reported under heldByPolicy rather than being pushed.
 *
 * FAST_RECOVER_HONOUR_SCHEDULE=true (config/env.js) makes this sweep wait
 * for each lead's next_retry_at too, so the retry backoff applies even when
 * fast-recover is the only retry cron. A lead with no next_retry_at is due.
 */
router.post('/cron/fast-recover', backgroundRun, async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const fastRecoverStartedAt = Date.now();
    const deadline = Math.min(workDeadline(fastRecoverStartedAt) ?? Infinity,
      fastRecoverStartedAt + FAST_RECOVER_BUDGET_MS);
    const catalystApp = usageContext.initialize(catalyst, req);
    const results = {};
    // Due maintenance goes first because its narrow daily window may not be
    // present on the next invocation. It shares the same request deadline.
    if (isReconciliationDue()) {
      usageContext.setStage('reconciliation');
      try {
        results.reconciliation = await dealerReconciliationService.runDealerReconciliation(catalystApp, {
          heldExistenceOnly: true, deadline,
        });
      } catch (err) {
        logger.error('cronRoutes', 'Reconciliation within fast recovery failed', err);
        results.reconciliation = { error: err.message };
        await alertReconciliationFailure(catalystApp, err);
      }
    }
    if (Date.now() < deadline && webhookEventRetention.isRetentionDue()) {
      usageContext.setStage('webhookEventRetention');
      try {
        results.webhookEventRetention = await webhookEventRetention.purgeOldWebhookEvents(catalystApp);
      } catch (err) {
        logger.error('cronRoutes', 'Webhook event retention within fast recovery failed', err);
        results.webhookEventRetention = { error: err.message };
      }
    }
    // OEM watch channel lifetime (OEM review 4.6): renewed once it runs low, so
    // a missed daily renewal cannot leave a gap. One read when not due.
    if (Date.now() < deadline) {
      usageContext.setStage('oemWatchChannel');
      try {
        results.oemWatchChannel = await ensureOemWatchChannelFresh(catalystApp, {
          alert: (details) => alertOemWatchChannel(catalystApp, details),
        });
      } catch (err) {
        logger.error('cronRoutes', 'OEM watch channel check within fast recovery failed', err);
        results.oemWatchChannel = { error: err.message };
      }
    }
    // Trailing sync for Dealers notifications skipped during a burst (one
    // read when nothing is pending).
    if (Date.now() < deadline) {
      usageContext.setStage('dealerSync');
      try {
        results.dealerSync = await dealerSyncService.runPendingDealerSync(catalystApp);
      } catch (err) {
        logger.error('cronRoutes', 'Pending dealer sync within fast recovery failed', err);
        results.dealerSync = { error: err.message };
      }
    }

    const windowSequence = Math.floor(fastRecoverStartedAt / (2 * 60 * 1000 * 4));
    const stages = [
      async () => {
        usageContext.setStage('outbound');
        const outbound = await outboundRetryScheduler.runOutboundRetrySweep(catalystApp, {
          ignoreSchedule: !getOutboundRetryConfig().fastRecoverHonourSchedule,
          includeRoutingHolds: true, deadline, windowSequence,
        });
        Object.assign(results, outbound);
        if (outbound.recovered > 0) logger.info('cronRoutes', `Fast recovery delivered ${outbound.recovered} lead(s)`);
      },
      async () => {
        usageContext.setStage('inboundReplay');
        try {
          results.inboundReplay = await inboundReplayScheduler.runInboundReplaySweep(catalystApp, { deadline, windowSequence });
        } catch (err) {
          logger.error('cronRoutes', 'Inbound replay within fast recovery failed', err);
          results.inboundReplay = { error: err.message };
        }
      },
      async () => {
        usageContext.setStage('slaCheck');
        try {
          results.slaCheck = await slaMonitorService.runSlaSweep(catalystApp, new Date(), { deadline, windowSequence });
        } catch (err) {
          logger.error('cronRoutes', 'SLA check within fast recovery failed', err);
          results.slaCheck = { error: err.message };
        }
      },
      async () => {
        usageContext.setStage('alertBatch');
        try {
          results.alertBatch = await integrationAlertBatchService.flushIfWindowElapsed(catalystApp, { deadline });
        } catch (err) {
          logger.error('cronRoutes', 'Alert batch flush within fast recovery failed', err);
          results.alertBatch = { error: err.message };
        }
      },
    ];
    // On the documented two-minute schedule each stage gets first use of the
    // budget once per four slots, consistently across function instances.
    // One sustained backlog cannot always monopolize the first position.
    const first = Math.floor(fastRecoverStartedAt / (2 * 60 * 1000)) % stages.length;
    for (let step = 0; step < stages.length; step += 1) {
      await stages[(first + step) % stages.length]();
    }
    usageContext.setStage(null);
    usageContext.annotateSweepOutcome(results);
    res.status(200).json({ success: true, mode: 'fast-recovery', results });
  } catch (err) {
    logger.error('cronRoutes', 'Fast recovery sweep failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/cron/replay-inbound-events', backgroundRun, async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const results = await inboundReplayScheduler.runInboundReplaySweep(catalystApp, deadlineOption(workDeadline(Date.now())));
    usageContext.annotateSweepOutcome(results);
    res.status(200).json({ success: true, results });
  } catch (err) {
    logger.error('cronRoutes', 'Inbound replay sweep failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/cron/check-lead-sla', backgroundRun, async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const results = await slaMonitorService.runSlaSweep(catalystApp);
    usageContext.annotateSweepOutcome(results);
    res.status(200).json({ success: true, results });
  } catch (err) {
    logger.error('cronRoutes', 'Lead SLA sweep failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/cron/reconcile-dealer-leads', backgroundRun, async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const results = await dealerReconciliationService.runDealerReconciliation(catalystApp, deadlineOption(workDeadline(Date.now())));
    usageContext.annotateSweepOutcome(results);
    res.status(200).json({ success: true, results });
  } catch (err) {
    logger.error('cronRoutes', 'Dealer reconciliation failed', err);
    await alertReconciliationFailure(usageContext.initialize(catalyst, req), err);
    res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/cron/daily-error-report', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const report = await dailyErrorReportService.sendDailyErrorReport(catalystApp);
    // The Dealer Unavailable reminder goes out with the daily report, as its own email.
    let dealerUnavailableReminder;
    try {
      dealerUnavailableReminder = await dealerUnavailableReminderService.sendDealerUnavailableReminder(catalystApp);
    } catch (reminderErr) {
      logger.error('cronRoutes', 'Dealer Unavailable reminder within the daily report failed', reminderErr);
      dealerUnavailableReminder = { error: reminderErr.message };
    }
    let webhookEventRetentionResult;
    try {
      webhookEventRetentionResult = await webhookEventRetention.purgeOldWebhookEvents(catalystApp);
    } catch (retentionErr) {
      logger.error('cronRoutes', 'Webhook event retention within the daily report failed', retentionErr);
      webhookEventRetentionResult = { error: retentionErr.message };
    }
    res.status(200).json({ success: true, report, dealerUnavailableReminder, webhookEventRetention: webhookEventRetentionResult });
  } catch (err) {
    logger.error('cronRoutes', 'Daily error report cron failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});
/**
 * Email-notification adapter preview (read-only): reads one sample notification
 * email with a draft template and says, per notification, which MG lead it
 * matches and what it would change. Writes nothing anywhere. Used to build and
 * prove a CRM's template from a real sample (DealerSocket screen-share).
 * Body: { dealerCode, template, email }.
 */
router.post('/cron/email-notification-preview', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  const { dealerCode, template, email } = req.body || {};
  if (!dealerCode || !template || typeof template !== 'object' || !email || typeof email !== 'object') {
    return res.status(400).json({ success: false, error: 'dealerCode, template and email are required' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const { processInboundEmail } = require('../services/integrations/emailNotifications/emailNotificationService');
    const result = await processInboundEmail(catalystApp, { dealer_code: String(dealerCode) }, email, { template });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Email notification preview failed', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

/**
 * Dealer Unavailable reminder on demand (it also runs with the daily error report).
 * Body: { dryRun: true } lists the stuck enquiries without sending the email.
 */
router.post('/cron/dealer-unavailable-reminder', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const result = await dealerUnavailableReminderService.sendDealerUnavailableReminder(catalystApp, {
      dryRun: req.body?.dryRun === true,
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    logger.error('cronRoutes', 'Dealer Unavailable reminder cron failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

/**
 * Sends a single test alert through the configured channel so email
 * delivery can be proven without waiting for a real Unhappy path to
 * occur. Protected by CRON_SECRET like the other operational routes.
 * The response reports which channel was used and whether the provider
 * accepted the message, so a silent misconfiguration is visible.
 */
router.post('/cron/test-alert', async (req, res) => {
  const providedSecret = req.headers['x-cron-secret'];
  if (!providedSecret || providedSecret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const catalystApp = usageContext.initialize(catalyst, req);
    const integrationAlertService = require('../services/integrations/integrationAlertService');

    // { all: true }: one [TEST] sample of every email the lead exchange sends.
    if (req.body?.all === true) {
      const { sendAllTestEmails } = require('../services/integrations/testEmailService');
      const all = await sendAllTestEmails(catalystApp);
      return res.status(200).json({ success: all.sent === all.total, smtpConfigured: integrationAlertService.smtpConfigured(), ...all });
    }

    const result = await integrationAlertService.sendTestAlert(catalystApp);

    res.status(200).json({
      success: true,
      smtpConfigured: integrationAlertService.smtpConfigured(),
      recipientsConfigured: Boolean(process.env.INTEGRATION_ALERT_TO_EMAILS),
      senderConfigured: Boolean(process.env.INTEGRATION_ALERT_FROM_EMAIL || process.env.SMTP_USER),
      result,
    });
  } catch (err) {
    logger.error('cronRoutes', 'Test alert failed', err);
    res.status(502).json({ success: false, error: err.message });
  }
});

module.exports = router;
