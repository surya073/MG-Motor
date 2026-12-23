'use strict';

/**
 * dealerStudioHeldUpdates.js
 * -----------------------------------------------------------------------
 * Keeps a Dealer Studio update that could not be applied at once, so it can be
 * replayed (Unhappy 4, CONCURRENT_UPDATE_IN_PROGRESS, 23 Dec 2026). Dealer
 * Studio neither redelivers a webhook nor lets us read a lead back, so without
 * a copy a held update was never retried.
 *
 * One webhook_events row per held MG lead (a cluster can cover several), with
 * the dealer's lead id and only the translated fields, encrypted. A row is
 * PENDING until it is applied or superseded: Dealer Studio posts the whole
 * cluster, so a newer applied post that carries every field of an older held
 * one replaces it. That also stops a replay putting an old status back.
 */

const crypto = require('crypto');
const { WEBHOOK_EVENTS_TABLE, INTEGRATION_LOGS_TABLE, safeQuoteForZcql } = require('./integrationTables');
const { isDealerStudioHeldUpdateStoreEnabled } = require('../../config/env');
const integrationAuthService = require('./integrationAuthService');
const { markWebhookEventStatus, MAX_STORED_PAYLOAD_LENGTH } = require('./webhookEventStore');
const logger = require('../../utils/logger');
const { parseProjectDateTime } = require('../../utils/projectTime');
const { toCatalystDateTime } = require('../../utils/dateFormat');

const KIND = 'DEALER_STUDIO_HELD_UPDATE';
const SUPERSEDED = 'TERMINAL:SUPERSEDED';
const MAX_ROWS = 50;
// Holds where the update never reached MG and nothing was wrong with it.
const NEVER_ATTEMPTED = ['CONCURRENT_UPDATE_IN_PROGRESS', 'CLAIM_UNAVAILABLE', 'LEAD_MAPPING_NOT_FOUND'];

function storesHeldUpdates(integration) {
  return integration?.crm_type === 'DEALER_STUDIO' && isDealerStudioHeldUpdateStoreEnabled();
}

/** The stored update of a webhook_events row, or null when it holds none that can be read. */
function readHeldUpdate(event) {
  if (!event?.payload_encrypted) return null;
  try {
    const stored = JSON.parse(integrationAuthService.decrypt(event.payload_encrypted));
    return stored?.kind === KIND && stored.record && typeof stored.record === 'object' ? stored : null;
  } catch (err) {
    logger.error('dealerStudioHeldUpdates', `Held update ${event.ROWID} could not be read; skipped`, err);
    return null;
  }
}

/** Whether `newer` was sent no earlier than `older` and carries every field of it. */
function supersedes(newer, older) {
  const newerAt = Date.parse(newer.at);
  const olderAt = Date.parse(older.at);
  if (Number.isNaN(newerAt) || Number.isNaN(olderAt) || newerAt < olderAt) return false;
  return Object.keys(older.record).every((key) => Object.prototype.hasOwnProperty.call(newer.record, key));
}

/**
 * One lead's update while it is being processed. Nothing here throws: a store
 * that fails leaves the update handled as it was before (held, not replayable).
 */
function trackUpdate(catalystApp, integration, externalLeadId, { record, syntheticMappings = [], statusTarget, at }) {
  const update = { kind: KIND, at: at || new Date().toISOString(), statusTarget, record, syntheticMappings };
  const enabled = storesHeldUpdates(integration);
  let rowId = null;
  let tried = false;

  const attempt = async (what, fallback, work) => {
    try {
      return await work();
    } catch (err) {
      logger.error('dealerStudioHeldUpdates', `Could not ${what} for dealer lead ${externalLeadId} (dealer ${integration.dealer_code})`, err);
      return fallback;
    }
  };

  return {
    /** Stores the update once; whether a replayable copy exists. */
    async save() {
      if (tried || !enabled) return Boolean(rowId);
      tried = true;
      return attempt('store a held update', false, async () => {
        const text = JSON.stringify(update);
        const encrypted = integrationAuthService.encrypt(text);
        if (encrypted.length > MAX_STORED_PAYLOAD_LENGTH) return false;
        const inserted = await catalystApp.datastore().table(WEBHOOK_EVENTS_TABLE).insertRow({
          integration_id: integration.ROWID,
          dealer_code: integration.dealer_code,
          external_lead_id: String(externalLeadId).slice(0, 255),
          payload_encrypted: encrypted,
          payload_hash: crypto.createHash('sha256').update(text).digest('hex'),
          dedupe_key: `${integration.ROWID}:held:${crypto.randomUUID()}`,
          processing_status: 'PENDING',
          received_at: toCatalystDateTime(),
          attempt_count: 1,
        });
        rowId = inserted.ROWID;
        return true;
      });
    },

    /** Whether a newer post has replaced this stored update since. */
    async isSuperseded() {
      if (!rowId) return false;
      return attempt('re-read a held update', false, async () => {
        const rows = await catalystApp.zcql().executeZCQLQuery(
          `SELECT processing_status FROM ${WEBHOOK_EVENTS_TABLE} WHERE ROWID = ${rowId} LIMIT 1`
        );
        return rows[0]?.[WEBHOOK_EVENTS_TABLE]?.processing_status === 'SUCCESS';
      });
    },

    /** After this update was applied: closes its own copy and every older held one it replaces. */
    async applied() {
      if (!enabled) return;
      await attempt('close held updates', undefined, async () => {
        if (rowId) await markWebhookEventStatus(catalystApp, rowId, 'SUCCESS');
        const rows = await catalystApp.zcql().executeZCQLQuery(
          `SELECT * FROM ${WEBHOOK_EVENTS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_lead_id = '${safeQuoteForZcql(externalLeadId)}' AND processing_status = 'PENDING' LIMIT ${MAX_ROWS}`
        );
        for (const row of rows) {
          const event = row[WEBHOOK_EVENTS_TABLE];
          const held = readHeldUpdate(event);
          if (held && supersedes(update, held)) {
            await markWebhookEventStatus(catalystApp, event.ROWID, 'SUCCESS', SUPERSEDED);
          }
        }
      });
    },
  };
}

/** A stored update in the shape replayInboundLeadFromStoredEvent works with; null when it is not one. */
function resolveHeldUpdate(event) {
  const stored = readHeldUpdate(event);
  if (!stored) return null;
  const hasStatus = Object.prototype.hasOwnProperty.call(stored.record, stored.statusTarget);
  return {
    externalLeadId: event.external_lead_id,
    record: stored.record,
    hasStatus,
    // Anything besides the status (an outcome, a contact edit, activities): such an
    // update is always applied, not closed by a newer status alone.
    hasFieldEdits: Object.keys(stored.record).some((key) => key !== stored.statusTarget && key !== 'modified_at'),
    syntheticMappings: stored.syntheticMappings || [],
    at: stored.at,
  };
}

/**
 * For updates held before copies were stored: whether every open hold of this
 * dealer lead was simply never attempted (busy or missing), and the dealer's status was applied afterwards.
 * That later post was the whole cluster, so nothing is left to replay.
 */
async function heldUpdatesOvertaken(catalystApp, integration, externalLeadId) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${INTEGRATION_LOGS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_lead_id = '${safeQuoteForZcql(externalLeadId)}' ORDER BY CREATEDTIME DESC LIMIT 200`
  );
  const logs = rows.map((row) => row[INTEGRATION_LOGS_TABLE]).filter((log) => log.direction === 'EXTERNAL_CRM_TO_ZOHO');
  const holds = logs.filter((log) => log.status === 'FAILED');
  if (holds.length === 0 || !holds.every((log) => NEVER_ATTEMPTED.some((code) => String(log.error_message || '').startsWith(code)))) return false;
  const time = (log) => parseProjectDateTime(log.CREATEDTIME)?.getTime() ?? NaN;
  const lastHold = Math.max(...holds.map(time));
  return logs.some((log) => log.status === 'SUCCESS' && time(log) > lastHold
    && String(log.field_changes || '').includes('"field":"lead_status"'));
}

module.exports = { heldUpdatesOvertaken, resolveHeldUpdate, storesHeldUpdates, supersedes, trackUpdate };
