'use strict';

const axios = require('axios');
const logger = require('../../../utils/logger');
const usageContext = require('../../usageContext');
const integrationAuthService = require('../integrationAuthService');
const { getProjectTimezone } = require('../../../config/env');
const { projectParts } = require('../../../utils/projectTime');
const { assertSafeUrl, safeRequestOptions } = require('./safeHttp');
const { MG_LEAD_ID_PATTERN, MESSAGE_MAX_CHARS } = require('./digitalDealerPayload');

/**
 * digitalDealerAdapter.js
 * -----------------------------------------------------------------------
 * Dedicated adapter for dealers on Digital Dealer's Metis CRM
 * (crm_type = 'DIGITAL_DEALER'), first Tamworth MG, Darwin MG, Townsville MG
 * and Burdekin MG. Same contract as every other adapter
 * (createLead/updateLead/getLead/testConnection), resolved through
 * crmAdapterFactory.getAdapter().
 *
 * CONTRACT - Digital Dealer "Lead API for MG Lead Exchange" v1.0 (19 Dec 2026)
 * and their requirements workbook answers, both in data/digitalDealerDocs/:
 *   - One live API. The sandbox is Digital Dealer's demonstration dealership on
 *     it; production enables each MG dealer one at a time. The base URL and API
 *     key come by secure link when the sandbox opens, so there is no default
 *     base URL: it is set on each connection.
 *   - Auth: X-API-Key (stored as the dealer's API_KEY credential); keys do not
 *     expire. X-Signature (hex HMAC-SHA256 of the body with a separate shared
 *     secret) is optional and not sent: no secret has been agreed.
 *     JSON, UTF-8. 1,000 requests a minute per key; body up to 1 MB.
 *   - Create: POST /api/v1/leads/ingest with the Lead Exchange record as MG
 *     holds it (MG's Zoho names; Digital Dealer maps them), plus mgLeadId (MG's
 *     reference: the MG Enquiry ID) and dealerId (MG's dealer code). Required:
 *     mgLeadId, dealerId, First_Name, and Email or Mobile. First time: 202
 *     { lead_id, mgLeadId, status: "accepted", received_at }. The same mgLeadId
 *     again: 200 with the original lead_id, nothing new created, so a resend
 *     after a timeout is safe. lead_id is the external lead id.
 *   - Look up: GET /api/v1/leads/reference/{mgLeadId} -> 200 { lead_id, mgLeadId,
 *     dealerId, received_at, status, lastUpdated } or 404 (send again). It takes
 *     MG's id only; getLead() is given Digital Dealer's lead_id, so it is declared
 *     unsupported (reconciliation and replay skip these dealers).
 *   - Update: PATCH /api/v1/leads/reference/{mgLeadId} with only the changed
 *     fields MG may update (UPDATE_KEYS) plus lastUpdated (ISO 8601 with offset).
 *     Any other field is a 422 naming it, so nothing else is sent. A blank never
 *     erases; an update older than the last applied one is ignored. 200
 *     { lead_id, applied fields }. Never creates a second lead.
 *   - Errors: { error: { code, message } }. 400 LI-001 / LI-005 (malformed or
 *     missing field, no Email and no Mobile), 401 LI-003 (key or signature),
 *     404 LI-006 (dealer code not enabled, or no lead with that mgLeadId), 422
 *     LI-007 (field MG may not update / value not accepted), 429 LI-004 (retry
 *     after a pause), 5xx INTERNAL_ERROR (retry with backoff). Suggested
 *     timeout 10 s, then a lookup or a resend.
 */

const DEFAULT_CREATE_PATH = '/api/v1/leads/ingest';
const LOOKUP_PATH_PREFIX = '/api/v1/leads/reference';
// Shown and stored for reference only: updates always go to LOOKUP_PATH_PREFIX/{mgLeadId}.
const DEFAULT_UPDATE_PATH = `${LOOKUP_PATH_PREFIX}/{mgLeadId}`;
const API_KEY_CREDENTIAL = 'API_KEY';
const MAX_BODY_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;
// An mgLeadId that is never an MG Enquiry ID: "Connect Dealer CRM" looks it up
// and expects 404, which proves the base URL and the key without a lead.
const CONNECTION_CHECK_MG_LEAD_ID = 'mg-connection-check';
// The fields Digital Dealer applies on a PATCH (MG Permissions sheet); any
// other is refused with a 422.
const UPDATE_KEYS = Object.freeze([
  'First_Name', 'Last_Name', 'Email', 'Mobile', 'Postcode', 'Receive_Offers_Updates', 'Accept_Privacy_Polic',
  'Nature_of_enquiry', 'Lead_Department', 'Enquiry_Model', 'Variant', 'Enquiry_Powertrain', 'Message',
]);

const capabilities = Object.freeze({
  createLead: true,
  updateLead: true,
  getLead: false,
  statusUpdate: false,
  webhook: true,
  duplicateSearch: false,
});

function configError(message) {
  const err = new Error(message);
  err.code = 'INVALID_CRM_CONFIGURATION';
  return err;
}

function payloadError(message) {
  const err = new Error(message);
  err.code = 'FIELD_MAPPING_INVALID';
  return err;
}

function baseUrlOf(integration) {
  const base = String(integration.base_url || '').trim().replace(/\/+$/, '');
  if (!base) throw configError('Digital Dealer needs the base URL it issued with the API key');
  return base;
}

function createPath(integration) {
  return String(integration.create_lead_endpoint || DEFAULT_CREATE_PATH).trim().replace(/\/+$/, '') || DEFAULT_CREATE_PATH;
}

function referencePath(mgLeadId) {
  return `${LOOKUP_PATH_PREFIX}/${encodeURIComponent(mgLeadId)}`;
}

function dealerIdOf(integration) {
  const dealerId = String(integration.dealer_code || '').trim();
  if (!dealerId) throw configError('Digital Dealer needs MG\'s dealer code (dealerId) on the connection');
  return dealerId;
}

/** An instant as ISO 8601 in the project's time zone, with its offset (2026-12-19T07:30:00+10:00). */
function isoWithOffset(value = Date.now(), timeZone = getProjectTimezone()) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  const p = projectParts(ms, timeZone);
  const pad = (n) => String(n).padStart(2, '0');
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetMinutes = Math.round((wall - Math.floor(ms / 1000) * 1000) / 60000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function classifyDigitalDealerError(err, operation) {
  const status = err.response?.status;
  if (status === 401) return 'AUTHENTICATION_FAILED';
  // LI-006 on a create: the dealer code is not enabled at Digital Dealer.
  // On an update or lookup it is the lead that is missing.
  if (status === 404) return operation === 'createLead' ? 'INVALID_CRM_CONFIGURATION' : 'NOT_FOUND';
  if (status === 400 || status === 413 || status === 422) return 'FIELD_MAPPING_INVALID';
  return 'EXTERNAL_CRM_ERROR'; // 429, 5xx, network/timeout
}

/** Digital Dealer's error code and message (which names a refused field), cut short; never the body or the key. */
function errorDetail(body) {
  let parsed = body;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return ''; }
  }
  const error = parsed && typeof parsed === 'object' ? parsed.error : null;
  if (!error || typeof error !== 'object') return '';
  const code = typeof error.code === 'string' ? error.code.trim().slice(0, 40) : '';
  const message = typeof error.message === 'string' ? error.message.trim().replace(/\s+/g, ' ').slice(0, 160) : '';
  return [code, message].filter(Boolean).join(' - ');
}

function wrapError(err, operation, contextMessage) {
  const detail = errorDetail(err.response?.data);
  const wrapped = new Error(`${contextMessage} (HTTP ${err.response?.status || 'network error'}${detail ? `: ${detail}` : ''})`);
  wrapped.code = classifyDigitalDealerError(err, operation);
  wrapped.response = err.response ? { status: err.response.status } : undefined;
  if (err.response?.status) {
    wrapped.vendor = { status: err.response.status, ...(detail ? { detail } : {}) };
  }
  return wrapped;
}

function serializeBody(body) {
  let serialized;
  try { serialized = JSON.stringify(body ?? {}); } catch {
    throw payloadError('Digital Dealer payload cannot be serialized as JSON');
  }
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
    throw payloadError(`Digital Dealer payload exceeds ${MAX_BODY_BYTES} bytes`);
  }
  return serialized;
}

async function getApiKey(catalystApp, integration) {
  const apiKey = await integrationAuthService.getDecryptedCredential(catalystApp, integration.ROWID, API_KEY_CREDENTIAL);
  if (!apiKey || !String(apiKey).trim()) {
    const err = new Error('Digital Dealer API key is not configured');
    err.code = 'AUTHENTICATION_FAILED';
    throw err;
  }
  return String(apiKey).trim();
}

async function send(catalystApp, integration, { method, path, body }) {
  const url = await assertSafeUrl(`${baseUrlOf(integration)}${path}`);
  const apiKey = await getApiKey(catalystApp, integration);
  const data = body === undefined ? undefined : serializeBody(body);
  const headers = { Accept: 'application/json', 'X-API-Key': apiKey };
  if (data !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
  return usageContext.trackApiCall(integration.dealer_code, () => axios.request({
    method,
    url: url.toString(),
    ...safeRequestOptions(url),
    headers,
    ...(data !== undefined ? { data } : {}),
    maxBodyLength: MAX_BODY_BYTES,
    timeout: REQUEST_TIMEOUT_MS,
  }));
}

function parseBody(response) {
  let body = response?.data;
  if (typeof body === 'string' && body.trim()) {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  return body && typeof body === 'object' ? body : null;
}

/** Digital Dealer's lead_id as text; nothing else is guessed at. */
function extractExternalLeadId(response) {
  const value = parseBody(response)?.lead_id;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() && value.trim().length <= 128) return value.trim();
  return undefined;
}

function hasText(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** Digital Dealer's own required-field checks, made before sending so a refusal names the field. */
function assertCreatable(body) {
  const problems = [];
  if (typeof body.mgLeadId !== 'string' || !MG_LEAD_ID_PATTERN.test(body.mgLeadId)) problems.push('mgLeadId (MG Enquiry ID as text)');
  if (!hasText(body.First_Name)) problems.push('First_Name');
  if (!hasText(body.Email) && !hasText(body.Mobile)) problems.push('Email or Mobile');
  if (problems.length) throw payloadError(`Digital Dealer lead is missing required fields: ${problems.join(', ')}`);
}

/** The part of a payload PATCH /leads/reference/{mgLeadId} accepts, blanks left out. */
function toUpdateBody(payload) {
  const update = {};
  UPDATE_KEYS.forEach((key) => {
    const value = payload?.[key];
    if (value === undefined || value === null) return;
    if (typeof value === 'string' && !value.trim()) return; // a blank never erases at Metis; not worth sending
    update[key] = key === 'Message' && typeof value === 'string' ? value.slice(0, MESSAGE_MAX_CHARS) : value;
  });
  return update;
}

function rethrow(err, integration, operation, message) {
  // Our own config / credential / payload errors already carry a code.
  if (!err.response && !err.isAxiosError && err.code) throw err;
  logger.error('digitalDealerAdapter', `${operation} failed for integration ${integration.ROWID} (HTTP ${err.response?.status || 'network error'})`);
  throw wrapError(err, operation, message);
}

async function createLead(catalystApp, integration, payload) {
  const body = { ...(payload || {}), dealerId: dealerIdOf(integration) };
  assertCreatable(body);
  logger.info('digitalDealerAdapter', `Create lead for dealer ${integration.dealer_code} sends fields: ${Object.keys(body).sort().join(', ')}`);
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'POST', path: createPath(integration), body });
  } catch (err) {
    rethrow(err, integration, 'createLead', 'Digital Dealer rejected the lead create request');
  }
  // 200 (not 202) is a resend of an mgLeadId Digital Dealer already holds.
  const duplicate = response.status === 200;
  if (duplicate) {
    logger.info('digitalDealerAdapter', `Digital Dealer already had MG lead ${body.mgLeadId} for dealer ${integration.dealer_code}; same lead returned`);
  }
  return { externalLeadId: extractExternalLeadId(response), httpStatus: response.status, raw: response.data, duplicate };
}

async function updateLead(catalystApp, integration, externalLeadId, payload) {
  const mgLeadId = typeof payload?.mgLeadId === 'string' ? payload.mgLeadId.trim() : '';
  if (!MG_LEAD_ID_PATTERN.test(mgLeadId)) {
    throw payloadError('Digital Dealer updates are keyed by mgLeadId (MG Enquiry ID), which this payload does not carry');
  }
  const fields = toUpdateBody(payload);
  if (Object.keys(fields).length === 0) {
    return { externalLeadId, httpStatus: 204, raw: null, skipped: true };
  }
  const body = { ...fields, lastUpdated: isoWithOffset() };
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'PATCH', path: referencePath(mgLeadId), body });
  } catch (err) {
    rethrow(err, integration, 'updateLead', 'Digital Dealer rejected the lead update request');
  }
  return { externalLeadId: extractExternalLeadId(response) || externalLeadId, httpStatus: response.status, raw: response.data };
}

async function getLead() {
  const err = new Error('Digital Dealer looks leads up by MG lead id only; getLead is not supported');
  err.code = 'UNSUPPORTED_OPERATION';
  throw err;
}

/**
 * Looks up an mgLeadId that never exists. 404 proves the base URL and the key
 * are accepted, without creating a lead (which would notify the dealer). The
 * lookup path carries no dealer code, so whether the dealer is enabled shows
 * only on the first create (404 there is INVALID_CRM_CONFIGURATION). 401 and
 * anything else unexpected are failures.
 */
async function testConnection(catalystApp, integration) {
  const start = Date.now();
  try {
    dealerIdOf(integration);
    const response = await send(catalystApp, integration, { method: 'GET', path: referencePath(CONNECTION_CHECK_MG_LEAD_ID) });
    // 200 would mean a lead with this id exists: the key still works.
    return { httpStatus: response.status, responseTimeMs: Date.now() - start, ok: true };
  } catch (err) {
    if (!err.response) {
      if (!err.isAxiosError && ['INVALID_CRM_CONFIGURATION', 'AUTHENTICATION_FAILED', 'DEALER_HOST_UNREACHABLE'].includes(err.code)) throw err;
      return { httpStatus: 0, responseTimeMs: Date.now() - start, ok: false };
    }
    const status = err.response.status;
    const code = typeof err.response.data?.error?.code === 'string' ? err.response.data.error.code.slice(0, 40) : undefined;
    const ok = status === 404;
    if (!ok) logger.info('digitalDealerAdapter', `Connection check for integration ${integration.ROWID} answered HTTP ${status}${code ? ` ${code}` : ''}`);
    return { httpStatus: ok ? 200 : status, responseTimeMs: Date.now() - start, ok, ...(ok ? {} : { error: code }) };
  }
}

module.exports = {
  createLead,
  updateLead,
  getLead,
  testConnection,
  capabilities,
  toUpdateBody,
  DEFAULT_CREATE_PATH,
  DEFAULT_UPDATE_PATH,
  UPDATE_KEYS,
  _test: { classifyDigitalDealerError, extractExternalLeadId, errorDetail, referencePath, assertCreatable, isoWithOffset },
};
