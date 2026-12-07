'use strict';

/**
 * webhookEventStore.js
 * -----------------------------------------------------------------------
 * Durable inbound webhook event store: dedupe keys, the claim/lease that
 * lets exactly one request process a repeated event, the stored (trimmed)
 * payload used for replay, and event status updates. Moved out of
 * crmIntegrationService.js unchanged; it still re-exports
 * checkAndRecordWebhookEvent and markWebhookEventStatus.
 */

const crypto = require('crypto');
const { WEBHOOK_EVENTS_TABLE, safeQuoteForZcql } = require('./integrationTables');
const { getFieldMappings } = require('./integrationRepository');
const { getFusionInboundEditFields, isFusionInboundV2Enabled, isInboundEventStoreEnabled } = require('../../config/env');
const integrationAuthService = require('./integrationAuthService');
const logger = require('../../utils/logger');
const { toCatalystDateTime } = require('../../utils/dateFormat');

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

module.exports = {
  MAX_DEDUPE_KEY_LENGTH,
  MAX_EVENT_ID_LENGTH,
  WEBHOOK_EVENT_LEASE_SECONDS,
  usesInboundEventStore,
  webhookDedupeKey,
  leaseUntil,
  isDuplicateConstraintError,
  MAX_STORED_PAYLOAD_LENGTH,
  FUSION_REPLAY_FIELDS,
  STORED_PAYLOAD_VERSION,
  readPath,
  writePath,
  storedEditPaths,
  payloadToStore,
  durableEventColumns,
  parseUtcDateTime,
  claimRepeatedWebhookEvent,
  checkAndRecordWebhookEvent,
  markWebhookEventStatus,
};
