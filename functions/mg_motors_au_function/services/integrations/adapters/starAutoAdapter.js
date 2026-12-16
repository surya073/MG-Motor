'use strict';

const crypto = require('crypto');
const axios = require('axios');
const logger = require('../../../utils/logger');
const usageContext = require('../../usageContext');
const integrationAuthService = require('../integrationAuthService');
const { isStarAutoSigningEnabled } = require('../../../config/env');
const { assertSafeUrl, safeRequestOptions } = require('./safeHttp');
const { MG_LEAD_ID_PATTERN } = require('./starAutoPayload');

/**
 * starAutoAdapter.js
 * -----------------------------------------------------------------------
 * Dedicated adapter for dealers on Star Auto's CRM (crm_type = 'STAR_AUTO'),
 * first Melbourne City MG. Same contract as every other adapter
 * (createLead/updateLead/getLead/testConnection), resolved through
 * crmAdapterFactory.getAdapter().
 *
 * CONTRACT - Star Auto "MG Motor lead exchange API" v1.0 (11 Dec 2026,
 * https://portal.starauto.com.au/docs/partners/mg-motor; summarised in
 * data/melbourneCityMgDocs/Star_Auto_MG_Lead_Exchange_API.pdf) and Star Auto's
 * test-environment email (16 Dec 2026):
 *   - Base URL https://portal.starauto.com.au (production). Test environment:
 *     https://mgcheckin-staging.contact-feraler.workers.dev (set as the base URL
 *     on the test dealer's connection).
 *   - Every path is under /api/v1/partners/mg-motor/dealers/{dealerCode}, where
 *     dealerCode is MG's code for the dealership (integration.dealer_code).
 *     An unknown or not-enabled dealer code answers 404 unknown_dealer.
 *   - Auth: the API key Star Auto issued (stored as the dealer's API_KEY
 *     credential) in X-API-Key. X-Signature is optional: Base64 HMAC-SHA256 of
 *     the exact body bytes keyed with the SAME API key (not our webhook
 *     secret). Sent by default (STAR_AUTO_SIGN_REQUESTS); a wrong one is a 401.
 *     No Authorization header is sent.
 *   - Create: POST /leads. 201 { leadId, mgLeadId, duplicate: false, status,
 *     createdAt }. The same mgLeadId again for the same dealer answers 200 with
 *     the same leadId and duplicate: true, so a retry never duplicates. leadId
 *     is the external lead id.
 *   - Update: PATCH /leads/{mgLeadId} (keyed by MG's id, not Star Auto's) with
 *     message, natureOfEnquiry, enquiryVariant, enquiryPowertrain, chatUrl,
 *     chatTranscript. An absent field is left alone; an EMPTY one clears it, so
 *     blanks are never sent. Star Auto owns lead progress: enquiryStatus /
 *     enquiryOutcome are sent on create only, never on an update (MG's status
 *     mostly comes from Star Auto's own updates; sending it back is an echo).
 *   - Look up: GET /leads/{mgLeadId} -> { leadId, mgLeadId, status, createdAt }.
 *     getLead() is given Star Auto's leadId, which this path cannot take, so it
 *     is declared unsupported (reconciliation and replay skip these dealers).
 *   - Errors are { error: "<code>", issues?: [{ field, problem }] } (never the
 *     value). 400 invalid_payload / invalid_mg_lead_id / mg_lead_id_must_be_string
 *     / invalid_json, 401 unauthorized, 403 disabled, 404 unknown_dealer /
 *     not_found, 413 payload_too_large (128 KB), 429 rate_limited, 500
 *     server_error (safe to resend).
 */

const DEFAULT_BASE_URL = 'https://portal.starauto.com.au';
const STAGING_BASE_URL = 'https://mgcheckin-staging.contact-feraler.workers.dev';
const DEFAULT_CREATE_PATH = '/api/v1/partners/mg-motor/dealers/{dealerCode}/leads';
// Shown and stored for reference only: updates always go to the create path + /{mgLeadId}.
const DEFAULT_UPDATE_PATH = `${DEFAULT_CREATE_PATH}/{mgLeadId}`;
const DEALER_CODE_PLACEHOLDER = '{dealerCode}';
const API_KEY_CREDENTIAL = 'API_KEY';
const MAX_BODY_BYTES = 128 * 1024;
const REQUEST_TIMEOUT_MS = 15000;
// An mgLeadId that is never an MG Enquiry ID: "Connect Dealer CRM" looks it up and
// expects not_found, which proves the key and the dealer code without a lead.
const CONNECTION_CHECK_MG_LEAD_ID = 'mg-connection-check';
// PATCH /leads/{mgLeadId} takes only these (enquiryModel is accepted but not applied).
const UPDATE_KEYS = Object.freeze(['message', 'natureOfEnquiry', 'enquiryVariant', 'enquiryPowertrain', 'chatUrl', 'chatTranscript']);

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
  return String(integration.base_url || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

/** The dealer's /leads path, with MG's dealer code put into {dealerCode}. */
function leadsPath(integration) {
  const template = String(integration.create_lead_endpoint || DEFAULT_CREATE_PATH).trim().replace(/\/+$/, '');
  if (!template.includes(DEALER_CODE_PLACEHOLDER)) return template;
  const dealerCode = String(integration.dealer_code || '').trim();
  if (!dealerCode) throw configError('Star Auto needs the dealer code for the lead URL');
  return template.split(DEALER_CODE_PLACEHOLDER).join(encodeURIComponent(dealerCode));
}

function leadPath(integration, mgLeadId) {
  return `${leadsPath(integration)}/${encodeURIComponent(mgLeadId)}`;
}

function classifyStarAutoError(err) {
  const status = err.response?.status;
  const code = err.response?.data?.error;
  if (status === 401) return 'AUTHENTICATION_FAILED';
  if (status === 404 && code === 'unknown_dealer') return 'INVALID_CRM_CONFIGURATION';
  if (status === 404) return 'NOT_FOUND';
  if (status === 400 || status === 413 || status === 422) return 'FIELD_MAPPING_INVALID';
  return 'EXTERNAL_CRM_ERROR'; // 403 disabled, 429, 5xx, network/timeout
}

/**
 * Star Auto's error code and the names of the fields it refused, never a value
 * (Star Auto's issues never carry one either), the body, or the key.
 */
function errorDetail(body) {
  if (!body || typeof body !== 'object') return '';
  const code = typeof body.error === 'string' ? body.error.trim().slice(0, 60) : '';
  const issues = Array.isArray(body.issues)
    ? body.issues
      .filter((issue) => issue && typeof issue === 'object')
      .map((issue) => [issue.field, issue.problem ?? issue.message]
        .filter((v) => typeof v === 'string' && v.trim())
        .map((v) => v.trim().slice(0, 60))
        .join(': '))
      .filter(Boolean)
      .join('; ')
    : '';
  return [code, issues].filter(Boolean).join(' - ').slice(0, 240);
}

function wrapError(err, contextMessage) {
  const detail = errorDetail(err.response?.data);
  const wrapped = new Error(`${contextMessage} (HTTP ${err.response?.status || 'network error'}${detail ? `: ${detail}` : ''})`);
  wrapped.code = classifyStarAutoError(err);
  wrapped.response = err.response ? { status: err.response.status } : undefined;
  if (err.response?.status) {
    wrapped.vendor = { status: err.response.status, ...(detail ? { detail } : {}) };
  }
  return wrapped;
}

function signBody(apiKey, data) {
  return crypto.createHmac('sha256', apiKey).update(data, 'utf8').digest('base64');
}

function serializeBody(body) {
  let serialized;
  try { serialized = JSON.stringify(body ?? {}); } catch {
    throw payloadError('Star Auto payload cannot be serialized as JSON');
  }
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
    throw payloadError(`Star Auto payload exceeds ${MAX_BODY_BYTES} bytes`);
  }
  return serialized;
}

async function getApiKey(catalystApp, integration) {
  const apiKey = await integrationAuthService.getDecryptedCredential(catalystApp, integration.ROWID, API_KEY_CREDENTIAL);
  if (!apiKey || !String(apiKey).trim()) {
    const err = new Error('Star Auto API key is not configured');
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
  if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
    if (isStarAutoSigningEnabled()) headers['X-Signature'] = signBody(apiKey, data);
  }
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

/** Star Auto's leadId as text; nothing else is guessed at. */
function extractExternalLeadId(response) {
  const value = parseBody(response)?.leadId;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() && value.trim().length <= 128) return value.trim();
  return undefined;
}

/** Star Auto's own checks, made before sending so a refusal names the field. */
function assertCreatable(body) {
  const problems = [];
  if (typeof body.mgLeadId !== 'string' || !MG_LEAD_ID_PATTERN.test(body.mgLeadId)) problems.push('mgLeadId (MG Enquiry ID as text)');
  if (typeof body.firstName !== 'string' || !body.firstName.trim()) problems.push('firstName');
  if (body.privacyPolicyAccepted !== true) problems.push('privacyPolicyAccepted (must be true)');
  if (!body.email && !body.mobile) problems.push('email or mobile');
  if (problems.length) throw payloadError(`Star Auto lead is missing required fields: ${problems.join(', ')}`);
}

/** The part of a payload PATCH /leads/{mgLeadId} accepts, blanks left out. */
function toUpdateBody(payload) {
  const update = {};
  UPDATE_KEYS.forEach((key) => {
    const value = payload?.[key];
    if (value === undefined || value === null) return;
    if (typeof value === 'string' && !value.trim()) return; // empty clears it at Star Auto
    update[key] = value;
  });
  return update;
}

function rethrow(err, integration, operation, message) {
  // Our own config / credential / payload errors already carry a code.
  if (!err.response && !err.isAxiosError && err.code) throw err;
  logger.error('starAutoAdapter', `${operation} failed for integration ${integration.ROWID} (HTTP ${err.response?.status || 'network error'})`);
  throw wrapError(err, message);
}

async function createLead(catalystApp, integration, payload) {
  const body = { ...(payload || {}) };
  assertCreatable(body);
  logger.info('starAutoAdapter', `Create lead for dealer ${integration.dealer_code} sends fields: ${Object.keys(body).sort().join(', ')}`);
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'POST', path: leadsPath(integration), body });
  } catch (err) {
    rethrow(err, integration, 'createLead', 'Star Auto rejected the lead create request');
  }
  const parsed = parseBody(response);
  if (parsed?.duplicate === true) {
    logger.info('starAutoAdapter', `Star Auto already had MG lead ${body.mgLeadId} for dealer ${integration.dealer_code}; same lead returned`);
  }
  return { externalLeadId: extractExternalLeadId(response), httpStatus: response.status, raw: response.data, duplicate: parsed?.duplicate === true };
}

async function updateLead(catalystApp, integration, externalLeadId, payload) {
  const mgLeadId = typeof payload?.mgLeadId === 'string' ? payload.mgLeadId.trim() : '';
  if (!MG_LEAD_ID_PATTERN.test(mgLeadId)) {
    throw payloadError('Star Auto updates are keyed by mgLeadId (MG Enquiry ID), which this payload does not carry');
  }
  const body = toUpdateBody(payload);
  if (Object.keys(body).length === 0) {
    return { externalLeadId, httpStatus: 204, raw: null, skipped: true };
  }
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'PATCH', path: leadPath(integration, mgLeadId), body });
  } catch (err) {
    rethrow(err, integration, 'updateLead', 'Star Auto rejected the lead update request');
  }
  return { externalLeadId: extractExternalLeadId(response) || externalLeadId, httpStatus: response.status, raw: response.data };
}

async function getLead() {
  const err = new Error('Star Auto looks leads up by MG lead id only; getLead is not supported');
  err.code = 'UNSUPPORTED_OPERATION';
  throw err;
}

/**
 * Looks up an mgLeadId that never exists. not_found (404) proves the key and the
 * dealer code are accepted, without creating a lead (which would trigger Star
 * Auto's new-enquiry automations). unknown_dealer, unauthorized and disabled are
 * failures; so is anything else unexpected.
 */
async function testConnection(catalystApp, integration) {
  const start = Date.now();
  try {
    const response = await send(catalystApp, integration, { method: 'GET', path: leadPath(integration, CONNECTION_CHECK_MG_LEAD_ID) });
    // 200 would mean a lead with this id exists: the key and dealer still work.
    return { httpStatus: response.status, responseTimeMs: Date.now() - start, ok: true };
  } catch (err) {
    if (!err.response) {
      if (!err.isAxiosError && ['INVALID_CRM_CONFIGURATION', 'AUTHENTICATION_FAILED', 'DEALER_HOST_UNREACHABLE'].includes(err.code)) throw err;
      return { httpStatus: 0, responseTimeMs: Date.now() - start, ok: false };
    }
    const status = err.response.status;
    const code = err.response.data?.error;
    const ok = status === 404 && code === 'not_found';
    if (!ok) logger.info('starAutoAdapter', `Connection check for integration ${integration.ROWID} answered HTTP ${status}${code ? ` ${String(code).slice(0, 40)}` : ''}`);
    return { httpStatus: ok ? 200 : status, responseTimeMs: Date.now() - start, ok, ...(ok ? {} : { error: code || undefined }) };
  }
}

module.exports = {
  createLead,
  updateLead,
  getLead,
  testConnection,
  capabilities,
  toUpdateBody,
  DEFAULT_BASE_URL,
  STAGING_BASE_URL,
  DEFAULT_CREATE_PATH,
  DEFAULT_UPDATE_PATH,
  _test: { classifyStarAutoError, extractExternalLeadId, errorDetail, leadsPath, leadPath, signBody, assertCreatable },
};
