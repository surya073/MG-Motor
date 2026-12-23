'use strict';

const logger = require('../../utils/logger');
const { parseProjectDateTime } = require('../../utils/projectTime');
const { getInboundReplayIdleSkipMinutes, isInboundEventStoreEnabled } = require('../../config/env');
const crmIntegrationService = require('./crmIntegrationService');
const crmAdapterFactory = require('./crmAdapterFactory');
const { guardSweep } = require('./sweepOverlapGuard');
const { withMappingCache } = require('./mappingRunCache');
const { tailWindow, countFrom } = require('./sweepWindow');

const INTEGRATION_LOGS_TABLE = 'integration_logs';
const DEALER_INTEGRATIONS_TABLE = 'dealer_integrations';
const LEAD_INTEGRATIONS_TABLE = 'lead_integrations';
const STATUS_MAPPINGS_TABLE = 'integration_status_mappings';
const MAX_ROWS_TO_SCAN = 200;
// Each sweep reads the oldest HEAD rows and a rotating TAIL slice (see
// sweepWindow.js). Rows that stay FAILED — awaiting a mapping, backed off,
// waiting for a dealer record — are not rewritten, so a fixed "oldest 200"
// window fills up with them and newer failures are never examined; the live
// data already holds 1,252 such rows.
const HEAD_ROWS = MAX_ROWS_TO_SCAN / 2;
const TAIL_ROWS = MAX_ROWS_TO_SCAN - HEAD_ROWS;
const REPLAY_CANDIDATE_WHERE =
  "WHERE happy_unhappy_path_name IN ('Unhappy 4', 'Unhappy 7', 'Unhappy 9') AND status = 'FAILED'";
const MAX_REPLAYS_PER_SWEEP = 20;

// Added for the 200+ dealer concurrency audit: MAX_REPLAYS_PER_SWEEP alone
// is a GLOBAL budget shared across every dealer, in CREATEDTIME order — a
// single dealer with a large backlog of old failed rows could occupy the
// entire sweep's budget, starving every other dealer's replay that sweep.
// This caps how many of those global replay slots any one dealer
// (integration_id) can consume per sweep; dealers beyond their own cap are
// simply deferred to the next sweep, not failed or expired.
const DEFAULT_MAX_REPLAYS_PER_DEALER_PER_SWEEP = 5;
const configuredMaxPerDealer = Number(process.env.MAX_REPLAYS_PER_DEALER_PER_SWEEP);
const MAX_REPLAYS_PER_DEALER_PER_SWEEP = Number.isFinite(configuredMaxPerDealer) && configuredMaxPerDealer > 0
  ? configuredMaxPerDealer
  : DEFAULT_MAX_REPLAYS_PER_DEALER_PER_SWEEP;

// Unhappy 7 retention: how long an out-of-order dealer update may wait for
// its MG enquiry before it is expired with a final alert. Default 24h;
// UNHAPPY_7_RETENTION_MINUTES shortens it for testing.
const DEFAULT_UNHAPPY_7_RETENTION_MINUTES = 24 * 60;
const configuredRetention = Number(process.env.UNHAPPY_7_RETENTION_MINUTES);
const UNHAPPY_7_RETENTION_MINUTES = Number.isFinite(configuredRetention) && configuredRetention > 0
  ? configuredRetention
  : DEFAULT_UNHAPPY_7_RETENTION_MINUTES;

// Catalyst system columns are written in the project timezone (PROJECT_TIMEZONE;
// see utils/projectTime.js), daylight saving included.
const parseSystemTimestamp = parseProjectDateTime;

// Each replay reads the record from the dealer CRM (one API credit). A
// held update that keeps failing is retried less often the longer it has
// been held: half its age, between 2 and 60 minutes. The oldest row's
// MODIFIEDTIME marks the last attempt.
const MIN_REPLAY_INTERVAL_MINUTES = 2;
const MAX_REPLAY_INTERVAL_MINUTES = 60;

function isReplayDue(oldestRow, waitedMinutes, now = Date.now()) {
  const lastTriedAt = parseSystemTimestamp(oldestRow.MODIFIEDTIME);
  if (!lastTriedAt) return true;
  const interval = Math.min(
    MAX_REPLAY_INTERVAL_MINUTES,
    Math.max(MIN_REPLAY_INTERVAL_MINUTES, Math.floor(waitedMinutes / 2))
  );
  return (now - lastTriedAt.getTime()) / 60000 >= interval;
}

// A hold with no stored copy and a dealer CRM that cannot be read back: nothing can be
// replayed, so it is only checked for a later update that made it moot. Marked in its
// error text, it is checked every few hours, and does not use up the replay budget
// that newer, replayable holds need (23 Dec 2026).
const NO_COPY_MARKER = ' | no stored copy';
const NO_COPY_RECHECK_MINUTES = 6 * 60;
const MAX_NO_COPY_CHECKS_PER_SWEEP = 40;

/** Marked as above, with no newer hold of the same dealer record since. */
function isWaitingWithoutCopy(logRows) {
  const checkedAt = parseSystemTimestamp(logRows[0].MODIFIEDTIME);
  return Boolean(checkedAt) && String(logRows[0].error_message || '').endsWith(NO_COPY_MARKER)
    && logRows.every((row) => !(parseSystemTimestamp(row.CREATEDTIME) > checkedAt));
}

/** When a held dealer record may be tried again (isReplayDue, or the slower no-copy check). */
function isGroupDue(logRows, waitedMinutes, now = Date.now()) {
  if (!isWaitingWithoutCopy(logRows)) return isReplayDue(logRows[0], waitedMinutes, now);
  return now - parseSystemTimestamp(logRows[0].MODIFIEDTIME).getTime() >= NO_COPY_RECHECK_MINUTES * 60000;
}

async function markNoCopy(catalystApp, oldestRow) {
  const text = String(oldestRow.error_message || '');
  try {
    await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
      ROWID: oldestRow.ROWID,
      status: 'FAILED',
      error_message: text.endsWith(NO_COPY_MARKER) ? text : text.slice(0, 500 - NO_COPY_MARKER.length) + NO_COPY_MARKER,
    });
  } catch (err) {
    logger.error('inboundReplayScheduler', `Could not mark log ROWID=${oldestRow.ROWID} as having no stored copy`, err);
  }
}

const MAPPING_ATTEMPT_MARKER = ' | replay-map:';
function readMappingAttempt(row) {
  try {
    const encoded = String(row.error_message || '').split(MAPPING_ATTEMPT_MARKER)[1];
    return encoded ? JSON.parse(Buffer.from(encoded, 'base64url').toString()) : null;
  } catch (_) { return null; }
}
async function markReplayAttempted(catalystApp, oldestRow, mappingAttempt) {
  try {
    await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
      ROWID: oldestRow.ROWID,
      status: 'FAILED',
      ...(mappingAttempt ? { error_message: (() => {
        const marker = MAPPING_ATTEMPT_MARKER + Buffer.from(JSON.stringify(mappingAttempt)).toString('base64url');
        return String(oldestRow.error_message || '').split(MAPPING_ATTEMPT_MARKER)[0].slice(0, Math.max(0, 500 - marker.length)) + marker;
      })() } : {}),
    });
  } catch (err) {
    logger.error('inboundReplayScheduler', `Could not mark replay attempt on log ROWID=${oldestRow.ROWID}`, err);
  }
}

function isOutOfOrderHold(logRow) {
  return logRow.happy_unhappy_path_name === 'Unhappy 7';
}

/**
 * Register Unhappy 7 step 4: a held out-of-order update must not sit
 * indefinitely. Closes every held row for the dealer record as EXPIRED
 * (no longer FAILED, so it leaves the replay queue) and records one final
 * Unhappy 7 entry that alerts, naming the pending event, the missing
 * prerequisite and how long it waited.
 */
async function expireOutOfOrderHold(catalystApp, integration, externalLeadId, logRows, waitedMinutes, prerequisite) {
  for (const logRow of logRows) {
    await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
      ROWID: logRow.ROWID,
      status: 'EXPIRED',
    });
  }
  await crmIntegrationService.recordScenario(catalystApp, {
    scenarioCode: 'Unhappy 7',
    integrationId: integration.ROWID,
    dealerCode: integration.dealer_code,
    direction: 'EXTERNAL_CRM_TO_ZOHO',
    operation: 'UPDATE_LEAD',
    status: 'EXPIRED',
    errorCode: 'OUT_OF_ORDER_EXPIRED',
    externalLeadId,
    reason:
      `Dealer update for record ${externalLeadId} expired after waiting ${waitedMinutes} min ` +
      `(retention ${UNHAPPY_7_RETENTION_MINUTES} min, ${logRows.length} held event(s)); ` +
      `missing prerequisite: ${prerequisite}. Not applied to MG.`,
    notify: true,
  });
}

function safeQuoteForZcql(value) {
  return String(value).replace(/'/g, "''");
}
const budgetSpent = (deadline) => typeof deadline === 'number' && Date.now() >= deadline;

function isMappingFailure(logRow) {
  return String(logRow.error_message || '').startsWith('STATUS_MAPPING_NOT_FOUND');
}

// Catalyst system timestamps ("YYYY-MM-DD HH:MM:SS:mmm", project timezone)
// order correctly as plain strings.
function latest(values) {
  return values.filter(Boolean).sort().pop() || '';
}

// How a hold stands right now: how long it has waited, whether Unhappy 7
// retention is past, whether it only waits for a status mapping, and whether
// its ordinary replay interval has elapsed. Rows are oldest first.
function holdState(logRows, now = Date.now()) {
  const heldSinceAt = parseSystemTimestamp(logRows[0].CREATEDTIME);
  const waitedMinutes = heldSinceAt ? Math.floor((now - heldSinceAt.getTime()) / 60000) : 0;
  const retentionExceeded = logRows.every(isOutOfOrderHold)
    && Boolean(heldSinceAt)
    && waitedMinutes >= UNHAPPY_7_RETENTION_MINUTES;
  const mappingFailuresOnly = logRows.every(isMappingFailure);
  return { heldSinceAt, waitedMinutes, retentionExceeded, mappingFailuresOnly };
}

// Quoted IN lists of 99 values: verified against live ZCQL on 22 Oct 2026.
const MAPPING_READ_CHUNK = 90;
const ZCQL_ROW_CAP = 300;

/**
 * COST_OPTIMIZATION_PLAN.md, Batch 3 (F4): the lead_integrations row of each
 * hold this sweep is about to examine, read in one query per integration
 * (per MAPPING_READ_CHUNK holds) instead of one query per hold. On 21 Oct
 * about half the held dealer records only waited for a status mapping and
 * paid that read on every sweep to learn nothing had changed.
 *
 * Returns "integration:record" -> row, or null when the row does not exist.
 * A key that is absent (chunk failed, or a capped result) is read singly by
 * the caller, exactly as before.
 */
async function prefetchLeadMappings(catalystApp, holds) {
  const found = new Map();
  const byIntegration = new Map();
  for (const { integrationId, externalLeadId } of holds) {
    if (!byIntegration.has(integrationId)) byIntegration.set(integrationId, new Set());
    byIntegration.get(integrationId).add(String(externalLeadId));
  }
  for (const [integrationId, idSet] of byIntegration) {
    const ids = [...idSet];
    for (let i = 0; i < ids.length; i += MAPPING_READ_CHUNK) {
      const chunk = ids.slice(i, i + MAPPING_READ_CHUNK);
      try {
        const rows = await catalystApp.zcql().executeZCQLQuery(
          `SELECT ROWID, external_crm_lead_id, last_error, MODIFIEDTIME FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integrationId} AND external_crm_lead_id IN (${chunk.map((id) => `'${safeQuoteForZcql(id)}'`).join(', ')})`
        );
        for (const wrapped of rows) {
          const row = wrapped[LEAD_INTEGRATIONS_TABLE];
          const key = `${integrationId}:${row.external_crm_lead_id}`;
          if (!found.has(key)) found.set(key, row);
        }
        // A capped result may have left rows out: only a complete one proves absence.
        if (rows.length < ZCQL_ROW_CAP) {
          for (const id of chunk) {
            const key = `${integrationId}:${id}`;
            if (!found.has(key)) found.set(key, null);
          }
        }
      } catch (err) {
        logger.error('inboundReplayScheduler', `Batched mapping read failed for integration ${integrationId}; reading singly`, err);
      }
    }
  }
  return found;
}

/**
 * Replays held inbound (dealer -> MG) updates: Unhappy 4, Unhappy 7 and
 * held Unhappy 9. The FAILED audit row is the durable queue reference
 * (integration + dealer record id); the source record is re-fetched from
 * the dealer so PII is not copied into a second raw-payload store, and
 * whatever the dealer holds NOW is what gets applied.
 *
 * Unhappy 4 per the register:
 *   - transport and validation failures are retried on every sweep;
 *   - mapping failures (an unmapped dealer status) are held until MG
 *     approves a mapping, so they are only re-tried once this dealer's
 *     status map has changed since the hold — or once the lead has synced
 *     successfully since (the dealer moved on to a mapped status);
 *   - a lead is replayed ONCE per sweep however many failed rows it has,
 *     and a success closes every one of them (RECOVERED), so the update is
 *     applied to MG exactly once;
 *   - a replay that is still failing is silent (no new log, no new alert);
 *     the original Unhappy 4 stays the single open record.
 */
async function selectReplayCandidates(catalystApp, now = Date.now(), windowSequence, where = REPLAY_CANDIDATE_WHERE) {
  // ZCQL's LIMIT offset is effectively 1-based; offset + 1 is a true 0-based offset.
  const slice = (offset, size) =>
    catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${INTEGRATION_LOGS_TABLE} ${where} ORDER BY CREATEDTIME ASC, ROWID ASC LIMIT ${offset + 1}, ${size}`
    );

  const head = await slice(0, HEAD_ROWS);
  if (head.length < HEAD_ROWS) return head;

  const total = countFrom(
    await catalystApp.zcql().executeZCQLQuery(
      `SELECT COUNT(ROWID) FROM ${INTEGRATION_LOGS_TABLE} ${where}`
    ),
    INTEGRATION_LOGS_TABLE
  );
  const tail = tailWindow({ total, headSize: HEAD_ROWS, tailSize: TAIL_ROWS, now, windowSequence });
  if (!tail) return head;

  const tailRows = await slice(tail.offset, TAIL_ROWS);
  const seen = new Set(head.map((r) => r[INTEGRATION_LOGS_TABLE].ROWID));
  return [...head, ...tailRows.filter((r) => !seen.has(r[INTEGRATION_LOGS_TABLE].ROWID))];
}

// Held rows of a removed dealer can never be replayed: nothing is mapped to MG any more
// (AU008 held 319 of 326 rows, some since 23 Sep, and each sweep re-read and re-tried
// them). They are left out of the candidate query, not closed or rewritten. The set is
// read afresh on every sweep, so a dealer that is brought back (no longer Removed) has
// its held rows picked up again on the next sweep. A dealer is left out only when every
// one of its dealer rows says Removed. If this cannot be read, nothing is left out and
// the sweep runs as before.
const MAX_EXCLUDED_INTEGRATIONS = 90;

async function removedDealerIntegrationIds(catalystApp) {
  try {
    const removedRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT dealer_code FROM dealers WHERE sync_status = 'Removed' LIMIT 1, 300`
    );
    const removedCodes = [...new Set(removedRows.map((wrapped) => String(wrapped.dealers?.dealer_code || '')).filter(Boolean))];
    if (removedCodes.length === 0) return [];
    const quoted = removedCodes.slice(0, MAX_EXCLUDED_INTEGRATIONS).map((code) => `'${safeQuoteForZcql(code)}'`).join(', ');
    const allRows = (await catalystApp.zcql().executeZCQLQuery(
      `SELECT dealer_code, sync_status FROM dealers WHERE dealer_code IN (${quoted})`
    )).map((wrapped) => wrapped.dealers);
    const stillActive = new Set(allRows
      .filter((row) => String(row.sync_status || '').toLowerCase() !== 'removed')
      .map((row) => String(row.dealer_code)));
    const codes = removedCodes.filter((code) => !stillActive.has(code));
    if (codes.length === 0) return [];
    const integrationRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID FROM ${DEALER_INTEGRATIONS_TABLE} WHERE dealer_code IN (${codes.slice(0, MAX_EXCLUDED_INTEGRATIONS).map((code) => `'${safeQuoteForZcql(code)}'`).join(', ')})`
    );
    return [...new Set(integrationRows
      .map((wrapped) => String(wrapped[DEALER_INTEGRATIONS_TABLE]?.ROWID || '').replace(/\D/g, ''))
      .filter(Boolean))].slice(0, MAX_EXCLUDED_INTEGRATIONS);
  } catch (err) {
    logger.error('inboundReplayScheduler', 'Could not read removed dealers; no dealer is left out of this sweep', err);
    return [];
  }
}

// Small queue (cost). When fewer rows are held than one read can return, every held
// row is read anyway, so whether their dealers were removed is checked only for the
// integrations those rows name (a handful of rows) instead of listing every removed
// dealer (about 50 rows) on every run. The rule is the same as removedDealerIntegrationIds:
// a dealer counts as removed only when every one of its dealer rows says Removed.
async function removedAmongIntegrations(catalystApp, integrationIds) {
  const ids = [...new Set(integrationIds.map((id) => String(id || '').replace(/\D/g, '')).filter(Boolean))];
  if (ids.length === 0) return new Set();
  const integrationRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID, dealer_code FROM ${DEALER_INTEGRATIONS_TABLE} WHERE ROWID IN (${ids.map((id) => `'${id}'`).join(', ')})`
  );
  const codeOf = new Map(integrationRows.map((wrapped) => [
    String(wrapped[DEALER_INTEGRATIONS_TABLE]?.ROWID || '').replace(/\D/g, ''),
    String(wrapped[DEALER_INTEGRATIONS_TABLE]?.dealer_code || ''),
  ]));
  const codes = [...new Set([...codeOf.values()].filter(Boolean))];
  if (codes.length === 0) return new Set();
  const dealerRows = (await catalystApp.zcql().executeZCQLQuery(
    `SELECT dealer_code, sync_status FROM dealers WHERE dealer_code IN (${codes.map((code) => `'${safeQuoteForZcql(code)}'`).join(', ')})`
  )).map((wrapped) => wrapped.dealers);
  const byCode = new Map();
  for (const row of dealerRows) {
    const code = String(row.dealer_code);
    const removed = String(row.sync_status || '').toLowerCase() === 'removed';
    byCode.set(code, (byCode.get(code) ?? true) && removed);
  }
  const removedIds = new Set();
  for (const [id, code] of codeOf) if (byCode.get(code) === true) removedIds.add(id);
  return removedIds;
}

function replayWhere(excludedIntegrationIds) {
  return excludedIntegrationIds.length
    ? `${REPLAY_CANDIDATE_WHERE} AND integration_id NOT IN (${excludedIntegrationIds.map((id) => `'${id}'`).join(', ')})`
    : REPLAY_CANDIDATE_WHERE;
}

// Idle skip (cost). Most sweeps find the same held rows, all backed off or waiting
// for a status mapping, and do nothing, yet each re-reads up to 200 of them. After
// such a sweep the next ones on this instance only run two one-row checks (the
// held-row count and the latest status-mapping change) and skip the full read while
// both are unchanged, no backoff or retention time has arrived, and the memo is
// younger than INBOUND_REPLAY_IDLE_SKIP_MINUTES. Anything else (a new or closed
// held row, an edited status map, a due backoff) runs the full sweep as before. A
// change this does not watch (a held lead's mapping resolving, a dealer becoming
// replayable) is picked up when the memo expires.
let idleMemo = null; // { count, mapVersion, until }

function resetIdleMemo() {
  idleMemo = null;
}

async function readIdleProbes(catalystApp, where = REPLAY_CANDIDATE_WHERE, knownCount = null) {
  const countRows = knownCount === null
    ? await catalystApp.zcql().executeZCQLQuery(`SELECT COUNT(ROWID) FROM ${INTEGRATION_LOGS_TABLE} ${where}`)
    : null;
  const mapRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT MODIFIEDTIME FROM ${STATUS_MAPPINGS_TABLE} ORDER BY MODIFIEDTIME DESC LIMIT 1`
  );
  return {
    count: knownCount === null ? countFrom(countRows, INTEGRATION_LOGS_TABLE) : knownCount,
    mapVersion: mapRows.length ? String(mapRows[0][STATUS_MAPPINGS_TABLE].MODIFIEDTIME || '') : '',
  };
}

/** When this held record could next need a replay or expiry because time passed (ms; 0 = now). */
function groupDueAt(logRows, state) {
  if (state.retentionExceeded) return 0;
  let due = Infinity;
  if (logRows.every(isOutOfOrderHold) && state.heldSinceAt) {
    due = state.heldSinceAt.getTime() + UNHAPPY_7_RETENTION_MINUTES * 60000;
  }
  if (!state.mappingFailuresOnly || readMappingAttempt(logRows[0])?.retry) {
    const lastTriedAt = parseSystemTimestamp(logRows[0].MODIFIEDTIME);
    if (!lastTriedAt) return 0;
    const interval = isWaitingWithoutCopy(logRows) ? NO_COPY_RECHECK_MINUTES : Math.min(
      MAX_REPLAY_INTERVAL_MINUTES,
      Math.max(MIN_REPLAY_INTERVAL_MINUTES, Math.floor(state.waitedMinutes / 2))
    );
    due = Math.min(due, lastTriedAt.getTime() + interval * 60000);
  }
  return due;
}

function sweepWasIdle(results) {
  return ['attempted', 'recovered', 'closedRows', 'closedUnreplayable', 'expired', 'terminal',
    'failed', 'dealerBudgetExhausted', 'deferred'].every((key) => !results[key]);
}

async function runLogDrivenReplay(catalystApp, { deadline, windowSequence } = {}, replayedKeys = new Set()) {
  if (budgetSpent(deadline)) return { skipped: true, reason: 'WORK_BUDGET_EXHAUSTED', deferredUnknown: true };
  // One count decides the path. Fewer held rows than one read returns: read them all and
  // look up only their own dealers. Otherwise exclude every removed dealer in the query.
  let heldCount = null;
  try {
    heldCount = countFrom(
      await catalystApp.zcql().executeZCQLQuery(`SELECT COUNT(ROWID) FROM ${INTEGRATION_LOGS_TABLE} ${REPLAY_CANDIDATE_WHERE}`),
      INTEGRATION_LOGS_TABLE
    );
  } catch (err) {
    logger.error('inboundReplayScheduler', 'Held-row count could not be read; using the full removed-dealer lookup', err);
  }
  const smallQueue = heldCount !== null && heldCount < HEAD_ROWS;
  const where = smallQueue ? REPLAY_CANDIDATE_WHERE : replayWhere(await removedDealerIntegrationIds(catalystApp));
  const idleSkipMinutes = getInboundReplayIdleSkipMinutes();
  let probes = null;
  if (idleSkipMinutes > 0) {
    try {
      probes = await readIdleProbes(catalystApp, where, smallQueue ? heldCount : null);
      if (idleMemo && Date.now() < idleMemo.until
        && idleMemo.count === probes.count && idleMemo.mapVersion === probes.mapVersion) {
        return { skipped: true, reason: 'REPLAY_IDLE_UNCHANGED', held: probes.count };
      }
    } catch (err) {
      probes = null;
      logger.error('inboundReplayScheduler', 'Idle checks could not be read; running the full sweep', err);
    }
    idleMemo = null;
  }
  let queuedRows = await selectReplayCandidates(catalystApp, Date.now(), windowSequence, where);
  if (smallQueue && queuedRows.length) {
    try {
      const removedIds = await removedAmongIntegrations(
        catalystApp, queuedRows.map((wrapped) => wrapped[INTEGRATION_LOGS_TABLE].integration_id)
      );
      if (removedIds.size) {
        queuedRows = queuedRows.filter((wrapped) => !removedIds.has(String(wrapped[INTEGRATION_LOGS_TABLE].integration_id || '').replace(/\D/g, '')));
      }
    } catch (err) {
      logger.error('inboundReplayScheduler', 'Could not check the dealers of the held rows; none is left out of this sweep', err);
    }
  }
  const results = {
    queued: queuedRows.length,
    leads: 0,
    attempted: 0,
    recovered: 0,
    closedRows: 0,
    stillWaiting: 0,
    awaitingMapping: 0,
    backedOff: 0,
    expired: 0,
    terminal: 0,
    terminalClosedRows: 0,
    failed: 0,
    dealerBudgetExhausted: 0,
    closedUnreplayable: 0,
    noStoredCopy: 0,
  };

  // One group per dealer record, oldest first.
  const groups = new Map();
  for (const wrapped of queuedRows) {
    if (budgetSpent(deadline)) return { ...results, reason: 'WORK_BUDGET_EXHAUSTED', deferredUnknown: true };
    const logRow = wrapped[INTEGRATION_LOGS_TABLE];
    if (!logRow.integration_id || !logRow.external_lead_id) {
      // Nothing identifies a dealer record to replay, so it would wait for
      // ever; close it, keeping the original reason (Batch 6, audit L7).
      try {
        await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
          ROWID: logRow.ROWID,
          status: 'CLOSED',
          error_message: `${logRow.error_message || ''} | closed: no dealer record to replay`.slice(0, 500),
        });
        results.closedUnreplayable += 1;
      } catch (err) {
        logger.error('inboundReplayScheduler', `Could not close unreplayable log ROWID=${logRow.ROWID}`, err);
        results.stillWaiting += 1;
      }
      continue;
    }
    const key = `${logRow.integration_id}:${logRow.external_lead_id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(logRow);
  }
  results.leads = groups.size;
  let nextDueAt = Infinity;
  for (const logRows of groups.values()) nextDueAt = Math.min(nextDueAt, groupDueAt(logRows, holdState(logRows)));

  const integrationCache = new Map();
  const statusMapChangedAt = new Map();

  async function getIntegration(integrationId) {
    if (!integrationCache.has(integrationId)) {
      const rows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT * FROM ${DEALER_INTEGRATIONS_TABLE} WHERE ROWID = ${integrationId} LIMIT 1`
      );
      integrationCache.set(integrationId, rows.length ? rows[0][DEALER_INTEGRATIONS_TABLE] : null);
    }
    return integrationCache.get(integrationId);
  }

  async function getStatusMapChangedAt(integrationId) {
    if (!statusMapChangedAt.has(integrationId)) {
      const rows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT MODIFIEDTIME FROM ${STATUS_MAPPINGS_TABLE} WHERE integration_id = ${integrationId} ORDER BY MODIFIEDTIME DESC LIMIT 1`
      );
      statusMapChangedAt.set(integrationId, rows.length ? rows[0][STATUS_MAPPINGS_TABLE].MODIFIEDTIME : '');
    }
    return statusMapChangedAt.get(integrationId);
  }

  // A dealer CRM that cannot be read back is replayable only from stored events.
  const isReplayable = (integration) => Boolean(integration) && (
    !integration.crm_type || crmAdapterFactory.supports(integration.crm_type, 'getLead') ||
    crmIntegrationService.canReplayFromStoredEvents(integration)
  );

  // Batch 3 (cost): batch the mapping reads of the holds the loop below will
  // read. Holds past Unhappy 7 retention are left out, so the row an expiry
  // relies on is read just before it, as before.
  const prefetchHolds = [];
  for (const logRows of groups.values()) {
    if (budgetSpent(deadline)) break;
    const state = holdState(logRows);
    if (state.retentionExceeded) continue;
    if (!state.mappingFailuresOnly && !isGroupDue(logRows, state.waitedMinutes)) continue;
    let integration;
    try { integration = await getIntegration(logRows[0].integration_id); } catch (_) { continue; }
    if (!isReplayable(integration)) continue;
    prefetchHolds.push({ integrationId: logRows[0].integration_id, externalLeadId: logRows[0].external_lead_id });
  }
  const leadMappings = prefetchHolds.length ? await prefetchLeadMappings(catalystApp, prefetchHolds) : new Map();

  const replaysByDealer = new Map(); // integration_id -> replays attempted so far this sweep

  let groupsVisited = 0;
  for (const logRows of groups.values()) {
    if (results.attempted >= MAX_REPLAYS_PER_SWEEP || results.noStoredCopy >= MAX_NO_COPY_CHECKS_PER_SWEEP) break;
    // CRON_WORK_BUDGET_MS (Batch 8, S3): the rest waits for the next sweep.
    if (budgetSpent(deadline)) {
      results.deferred = groups.size - groupsVisited;
      break;
    }
    groupsVisited += 1;
    const { integration_id: integrationId, external_lead_id: externalLeadId } = logRows[0];

    if ((replaysByDealer.get(integrationId) || 0) >= MAX_REPLAYS_PER_DEALER_PER_SWEEP) {
      results.dealerBudgetExhausted += 1;
      continue;
    }

    // Unhappy 7 expiry applies only when EVERY held row for this dealer
    // record is an out-of-order hold; rows are oldest first, so logRows[0]
    // is when the wait began.
    const { waitedMinutes, retentionExceeded, mappingFailuresOnly } = holdState(logRows);
    // Ordinary replay backoff is already known from the durable log. Avoid
    // reloading its mapping/dealer while waiting; map changes and expiry
    // still get their immediate release/retention checks.
    if (!mappingFailuresOnly && !retentionExceeded && !isGroupDue(logRows, waitedMinutes)) {
      results.backedOff += 1;
      continue;
    }

    let mappingAttempt;
    try {
      // Batch 3 (cost): a hold whose integration is missing or cannot be
      // replayed waits whatever its mapping says, so decide that first.
      // Past retention the original order stands (expiry needs no readable CRM).
      if (!retentionExceeded) {
        let known;
        try { known = await getIntegration(integrationId); } catch (_) { known = undefined; }
        if (known === null) {
          // The dealer integration was deleted (read succeeded, no row): these rows can
          // never be replayed, and a new connection gets a new id. Retire the replay
          // references so every sweep stops re-reading them, as terminal rows are
          // retired below; the audit rows and their original reason stay.
          try {
            for (const logRow of logRows) {
              await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
                ROWID: logRow.ROWID,
                status: 'EXPIRED',
                error_message: `${logRow.error_message || ''} | closed: dealer integration no longer exists`.slice(0, 500),
              });
              results.closedUnreplayable += 1;
            }
          } catch (closeErr) {
            logger.error('inboundReplayScheduler', `Could not retire held rows of deleted integration ${integrationId}`, closeErr);
            results.stillWaiting += 1;
          }
          continue;
        }
        if (known !== undefined && !isReplayable(known)) {
          results.stillWaiting += 1;
          continue;
        }
      }
      const prefetchKey = `${integrationId}:${externalLeadId}`;
      const mappingRows = leadMappings.has(prefetchKey)
        ? (leadMappings.get(prefetchKey) ? [{ [LEAD_INTEGRATIONS_TABLE]: leadMappings.get(prefetchKey) }] : [])
        : await catalystApp.zcql().executeZCQLQuery(
          `SELECT ROWID, last_error, MODIFIEDTIME FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integrationId} AND external_crm_lead_id = '${safeQuoteForZcql(externalLeadId)}' LIMIT 1`
        );
      if (mappingRows.length === 0) {
        const integrationForExpiry = retentionExceeded ? await getIntegration(integrationId) : null;
        if (integrationForExpiry) {
          await expireOutOfOrderHold(
            catalystApp, integrationForExpiry, externalLeadId, logRows, waitedMinutes,
            'no MG enquiry was ever linked to this dealer record'
          );
          results.expired += 1;
        } else {
          results.stillWaiting += 1;
        }
        continue;
      }
      const leadMapping = mappingRows[0][LEAD_INTEGRATIONS_TABLE];

      const integration = await getIntegration(integrationId);
      // A dealer CRM that cannot be read back (Fusion SD) is replayed from its
      // stored webhook events when INBOUND_EVENT_STORE is on (Batch 6);
      // otherwise its held rows are left untouched rather than failing on
      // every sweep.
      const readable = Boolean(integration) &&
        (!integration.crm_type || crmAdapterFactory.supports(integration.crm_type, 'getLead'));
      const fromStoredEvents = Boolean(integration) && !readable &&
        crmIntegrationService.canReplayFromStoredEvents(integration);
      if (!integration || (!readable && !fromStoredEvents)) {
        results.stillWaiting += 1;
        continue;
      }

      if (mappingFailuresOnly) {
        const heldSince = latest(logRows.map((row) => row.CREATEDTIME));
        const mapVersion = await getStatusMapChangedAt(integrationId);
        const resolvedVersion = !String(leadMapping.last_error || '').startsWith('UNMAPPED_STATUS')
          ? String(leadMapping.MODIFIEDTIME || '') : '';
        mappingAttempt = { map: mapVersion, resolved: resolvedVersion, retry: false };
        const previous = readMappingAttempt(logRows[0]);
        const changed = previous
          ? previous.map !== mapVersion || previous.resolved !== resolvedVersion
          : mapVersion > heldSince || resolvedVersion > heldSince;
        if (!changed && !previous?.retry) {
          results.awaitingMapping += 1;
          continue;
        }
        if (!changed && !isReplayDue(logRows[0], waitedMinutes)) {
          results.backedOff += 1;
          continue;
        }
      }

      results.attempted += 1;
      replayedKeys.add(`${integrationId}:${externalLeadId}`);
      replaysByDealer.set(integrationId, (replaysByDealer.get(integrationId) || 0) + 1);
      const replay = fromStoredEvents
        ? await crmIntegrationService.replayInboundLeadFromStoredEvent(
          catalystApp,
          integration,
          externalLeadId,
          undefined,
          { replay: true }
        )
        : await crmIntegrationService.replayInboundLead(
          catalystApp,
          integration,
          externalLeadId,
          undefined,
          { replay: true }
        );

      if (replay?.terminal) {
        // A removed lead or obsolete dealer assignment cannot become valid
        // for this historical event. Preserve the audit rows, but retire their
        // replay references so later sweeps do not re-read the dealer forever.
        for (const logRow of logRows) {
          await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
            ROWID: logRow.ROWID,
            status: 'EXPIRED',
          });
          results.terminalClosedRows += 1;
        }
        results.expired += 1;
        results.terminal += 1;
        continue;
      }

      if (replay?.held && replay.reason === 'NO_STORED_EVENT' && !mappingAttempt) {
        // Nothing was replayed: give the slot back.
        results.attempted -= 1;
        replaysByDealer.set(integrationId, replaysByDealer.get(integrationId) - 1);
        await markNoCopy(catalystApp, logRows[0]);
        results.noStoredCopy += 1;
        results.stillWaiting += 1;
        continue;
      }

      if (replay?.held) {
        await markReplayAttempted(catalystApp, logRows[0], mappingAttempt && {
          ...mappingAttempt, retry: Boolean(replay.reason && replay.reason !== 'STATUS_MAPPING_NOT_FOUND'),
        });
        results.stillWaiting += 1;
        continue;
      }

      for (const logRow of logRows) {
        await catalystApp.datastore().table(INTEGRATION_LOGS_TABLE).updateRow({
          ROWID: logRow.ROWID,
          status: 'RECOVERED',
        });
        results.closedRows += 1;
      }
      results.recovered += 1;
    } catch (err) {
      // A linked record whose MG lead mirror never became available is the
      // other Unhappy 7 shape; past retention it expires the same way.
      if (retentionExceeded) {
        try {
          const integrationForExpiry = await getIntegration(integrationId);
          if (integrationForExpiry) {
            await expireOutOfOrderHold(
              catalystApp, integrationForExpiry, externalLeadId, logRows, waitedMinutes,
              'the MG enquiry record was not available in Lead Exchange'
            );
            results.expired += 1;
            continue;
          }
        } catch (expiryErr) {
          logger.error('inboundReplayScheduler', `Failed to expire held record ${externalLeadId}`, expiryErr);
        }
      }
      // Still failing (e.g. MG CRM unreachable). The replay was silent, so
      // the original FAILED rows stay open and are retried after a backoff.
      await markReplayAttempted(catalystApp, logRows[0], mappingAttempt && { ...mappingAttempt, retry: true });
      results.failed += 1;
      logger.error(
        'inboundReplayScheduler',
        `Replay failed for dealer record ${externalLeadId} (integration ${integrationId})`,
        err
      );
    }
  }

  if (probes && sweepWasIdle(results)) {
    idleMemo = { ...probes, until: Math.min(nextDueAt, Date.now() + idleSkipMinutes * 60000) };
  }
  logger.info('inboundReplayScheduler', `Sweep complete: ${JSON.stringify(results)}`);
  return results;
}

const WEBHOOK_EVENTS_TABLE = 'webhook_events';
const STORED_EVENT_SCAN_ROWS = 100;
// A stored event still unfinished after this long is no longer retried here
// (it stays in the table for review and retention).
const STORED_EVENT_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;

function parseUtcColumn(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const parsed = new Date(`${raw.replace(' ', 'T').slice(0, 19)}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isTrue(value) {
  return !(value === false || value === 0 || String(value).toLowerCase() === 'false' || String(value) === '0');
}

/**
 * OEM review 4.3: the log-driven sweep above finds a held event only through
 * a FAILED integration_logs row, so a stored event left PENDING, FAILED or
 * abandoned (RECEIVED, lease expired) without such a row was never retried.
 * This reads the unfinished stored events themselves and replays each dealer
 * lead once (replayInboundLeadFromStoredEvent applies them in event order),
 * leaving out leads the log-driven sweep already replayed this run. Each event
 * backs off like a held log row (half its age, 2-60 minutes) and is given up
 * after STORED_EVENT_GIVE_UP_MS.
 */
async function replayUnfinishedStoredEvents(catalystApp, { deadline, skip = new Set(), budget = MAX_REPLAYS_PER_SWEEP, now = Date.now() } = {}) {
  const out = { scanned: 0, leads: 0, attempted: 0, recovered: 0, stillHeld: 0, backedOff: 0, abandoned: 0, failed: 0 };
  if (budget <= 0) return out;
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${WEBHOOK_EVENTS_TABLE} WHERE processing_status IN ('PENDING', 'FAILED', 'RECEIVED') ORDER BY CREATEDTIME ASC LIMIT ${STORED_EVENT_SCAN_ROWS}`
  );
  out.scanned = rows.length;

  const groups = new Map();
  for (const wrapped of rows) {
    const event = wrapped[WEBHOOK_EVENTS_TABLE];
    if (!event?.integration_id || !event.external_lead_id || !event.payload_encrypted) continue;
    const created = parseSystemTimestamp(event.CREATEDTIME);
    if (created && now - created.getTime() > STORED_EVENT_GIVE_UP_MS) {
      out.abandoned += 1;
      continue;
    }
    if (event.processing_status === 'RECEIVED') {
      // Still being processed under a live lease, or a row with no lease at all.
      const lease = parseUtcColumn(event.lease_until);
      if (!lease || lease.getTime() > now) continue;
    }
    const key = `${event.integration_id}:${event.external_lead_id}`;
    if (skip.has(key) || groups.has(key)) continue;
    const waitedMinutes = created ? Math.max(0, (now - created.getTime()) / 60000) : 0;
    if (!isReplayDue(event, waitedMinutes, now)) {
      out.backedOff += 1;
      continue;
    }
    groups.set(key, { integrationId: String(event.integration_id).replace(/\D/g, ''), externalLeadId: event.external_lead_id });
  }
  out.leads = groups.size;

  const integrations = new Map();
  for (const { integrationId, externalLeadId } of groups.values()) {
    if (out.attempted >= budget || budgetSpent(deadline)) break;
    if (!integrationId) continue;
    if (!integrations.has(integrationId)) {
      const found = await catalystApp.zcql().executeZCQLQuery(
        `SELECT * FROM ${DEALER_INTEGRATIONS_TABLE} WHERE ROWID = ${integrationId} LIMIT 1`
      );
      integrations.set(integrationId, found[0]?.[DEALER_INTEGRATIONS_TABLE] || null);
    }
    const integration = integrations.get(integrationId);
    if (!integration || !isTrue(integration.inbound_enabled)
      || !crmIntegrationService.canReplayFromStoredEvents(integration)) continue;
    out.attempted += 1;
    try {
      const replay = await crmIntegrationService.replayInboundLeadFromStoredEvent(
        catalystApp, integration, externalLeadId, undefined, { replay: true }
      );
      if (!replay?.held || replay?.terminal) out.recovered += 1;
      else out.stillHeld += 1;
    } catch (err) {
      out.failed += 1;
      logger.error('inboundReplayScheduler', `Stored-event replay failed for dealer record ${externalLeadId} (integration ${integrationId})`, err);
    }
  }
  return out;
}

async function runInboundReplaySweepInternal(catalystApp, options = {}) {
  const replayedKeys = new Set();
  const results = await runLogDrivenReplay(catalystApp, options, replayedKeys);
  if (!isInboundEventStoreEnabled() || budgetSpent(options.deadline)) return results;
  try {
    const storedEvents = await replayUnfinishedStoredEvents(catalystApp, {
      deadline: options.deadline,
      skip: replayedKeys,
      budget: MAX_REPLAYS_PER_SWEEP - (results.attempted || 0),
    });
    if (storedEvents.attempted > 0) logger.info('inboundReplayScheduler', `Stored-event pass: ${JSON.stringify(storedEvents)}`);
    return { ...results, storedEvents };
  } catch (err) {
    logger.error('inboundReplayScheduler', 'Stored-event replay pass failed', err);
    return { ...results, storedEvents: { error: err.message } };
  }
}

// Guarded against re-entrant overlap on the same warm instance — see
// sweepOverlapGuard.js. Exported name/signature unchanged.
const runInboundReplaySweep = guardSweep('inboundReplaySweep', withMappingCache(runInboundReplaySweepInternal));

module.exports = {
  runInboundReplaySweep,
  _test: { parseSystemTimestamp, selectReplayCandidates, HEAD_ROWS, TAIL_ROWS, resetIdleMemo, replayUnfinishedStoredEvents },
};
