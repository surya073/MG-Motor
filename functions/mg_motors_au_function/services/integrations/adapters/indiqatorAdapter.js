'use strict';

const axios = require('axios');
const logger = require('../../../utils/logger');
const usageContext = require('../../usageContext');
const integrationAuthService = require('../integrationAuthService');
const { assertSafeUrl, safeRequestOptions } = require('./safeHttp');
const { nestDottedKeys } = require('./nestDottedKeys');

/**
 * indiqatorAdapter.js
 * -----------------------------------------------------------------------
 * Dedicated adapter for dealers whose CRM is Indiqator's LeadDriver
 * (crm_type = 'INDIQATOR'). Same contract as every other adapter
 * (createLead/updateLead/getLead/testConnection), resolved through
 * crmAdapterFactory.getAdapter().
 *
 * CONTRACT - LeadDriver Leads API v1 (https://api.public.ramp.indiqator.com.au/docs/,
 * OpenAPI at /swagger/partner/swagger.json, saved as
 * data/indiqatorDocs/Indiqator_API_Documentation.pdf) and Indiqator's onboarding
 * email (Dec 2026: sandbox credentials, MG Test Department ID):
 *   - Base URL https://api.public.ramp.indiqator.com.au.
 *   - POST /oauth/token, JSON TokenExchangeCommand { grant_type:
 *     client_credentials, client_id, client_secret } -> { access_token,
 *     token_type, expires_in }. The id and secret are the dealer's
 *     INDIQATOR_CLIENT_ID / INDIQATOR_CLIENT_SECRET credentials. The token is
 *     cached per integration until shortly before it expires; a 401 drops it
 *     and the request is retried once with a new one.
 *   - Every create needs a sellerIdentifier: the dealership department the lead
 *     goes to. Indiqator gives a Department ID per dealer
 *     (dealer_integrations.indiqator_department_id); GET /api/departments/{id}
 *     returns its sellerIdentifier, cached per integration.
 *   - Create: POST /api/leads (CreateLeadCommand) -> 201 CreateLeadResponse
 *     { leadId (uuid), status CREATED | ALREADY_PROCESSED | ERROR, requestId }.
 *     The request identifier is derived from MG's lead id (indiqatorPayload), so
 *     a retry is ALREADY_PROCESSED and answers with the same leadId. An enquiry
 *     can be merged into the customer's open lead: leadId is that lead.
 *   - Read: GET /api/leads/{id} -> WebhookLeadItem.
 *   - There is NO lead-update endpoint: once created, Indiqator owns the lead.
 *     updateLead sends nothing and reports the update as skipped.
 *   - Errors are RFC 7807 ProblemDetails { title, detail, status }.
 *
 * Not connected yet: Indiqator's outbound lead-update webhook (LeadCreated /
 * LeadUpdated -> WebhookLeadItem). Until its inbound translation exists,
 * getLead is declared unsupported so reconciliation and replay skip these
 * dealers.
 */

const DEFAULT_BASE_URL = 'https://api.public.ramp.indiqator.com.au';
const DEFAULT_CREATE_PATH = '/api/leads';
const TOKEN_PATH = '/oauth/token';
const DEPARTMENTS_PATH = '/api/departments';
const MAX_BODY_BYTES = 64000;
const DEFAULT_TOKEN_LIFETIME_SEC = 3600;
const MAX_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const SELLER_CACHE_MS = 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const capabilities = Object.freeze({
  createLead: true,
  updateLead: false,
  getLead: false,
  statusUpdate: false,
  webhook: false,
  duplicateSearch: false,
});

const tokenCache = new Map(); // integrationId -> { accessToken, refreshAt }
const inFlightRefreshes = new Map(); // integrationId -> Promise<string>
const sellerCache = new Map(); // integrationId -> { departmentId, sellerIdentifier, expiresAt }

function configError(message) {
  const err = new Error(message);
  err.code = 'INVALID_CRM_CONFIGURATION';
  return err;
}

function isUuid(value) {
  return UUID_RE.test(String(value ?? '').trim());
}

function baseUrlOf(integration) {
  return String(integration.base_url || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function departmentIdOf(integration) {
  const id = String(integration.indiqator_department_id ?? '').trim();
  if (!isUuid(id)) throw configError('Indiqator department ID is not configured for this dealer');
  return id;
}

function classifyIndiqatorError(err) {
  const status = err.response?.status;
  if (status === 401 || status === 403) return 'AUTHENTICATION_FAILED';
  if (status === 400 || status === 409 || status === 422) return 'FIELD_MAPPING_INVALID';
  if (status === 404) return 'NOT_FOUND';
  return 'EXTERNAL_CRM_ERROR'; // 5xx, 429, network/timeout: retryable
}

function retryAfterSeconds(value) {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const seconds = /^\d+$/.test(text) ? Number(text) : Math.ceil((Date.parse(text) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

/**
 * Never includes the request body, the token or the client secret in a thrown
 * message: only the HTTP status and Indiqator's short ProblemDetails title/detail.
 */
function wrapError(err, contextMessage) {
  const body = err.response?.data;
  const parts = [body?.title, body?.detail].filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim());
  let detail = parts.join(': ').slice(0, 200);
  if (body?.errors && typeof body.errors === 'object') {
    const fieldErrors = Object.entries(body.errors)
      .map(([field, messages]) => `${String(field).slice(0, 60)}: ${[].concat(messages).filter((m) => typeof m === 'string').join(', ').slice(0, 80)}`)
      .join('; ');
    detail = [detail, fieldErrors].filter(Boolean).join(' - ').slice(0, 300);
  }
  const wrapped = new Error(`${contextMessage} (HTTP ${err.response?.status || 'network error'}${detail ? `: ${detail}` : ''})`);
  wrapped.code = classifyIndiqatorError(err);
  wrapped.response = err.response ? { status: err.response.status } : undefined;
  const retryAfter = retryAfterSeconds(err.response?.headers?.['retry-after'] ?? err.response?.headers?.['Retry-After']);
  if (err.response?.status) {
    wrapped.vendor = { status: err.response.status, ...(detail ? { detail } : {}), ...(retryAfter !== undefined ? { retryAfter } : {}) };
  }
  return wrapped;
}

// ------------------------------------------------------------------ token

async function requestNewToken(catalystApp, integration) {
  const tokenUrl = await assertSafeUrl(`${baseUrlOf(integration)}${TOKEN_PATH}`);
  const [clientId, clientSecret] = await Promise.all([
    integrationAuthService.getDecryptedCredential(catalystApp, integration.ROWID, 'INDIQATOR_CLIENT_ID'),
    integrationAuthService.getDecryptedCredential(catalystApp, integration.ROWID, 'INDIQATOR_CLIENT_SECRET'),
  ]);
  if (!clientId || !clientSecret) {
    const err = new Error('Indiqator credentials (client ID / client secret) are not fully configured');
    err.code = 'AUTHENTICATION_FAILED';
    throw err;
  }

  let response;
  try {
    usageContext.countToken('refresh');
    response = await usageContext.trackApiCall(integration.dealer_code, () => axios.post(
      tokenUrl.toString(),
      JSON.stringify({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
      {
        ...safeRequestOptions(tokenUrl),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        timeout: 10000,
      }
    ));
  } catch (err) {
    // Only the status is logged: the request body carries the client secret.
    logger.error('indiqatorAdapter', `Token request failed for integration ${integration.ROWID} (HTTP ${err.response?.status || 'network error'})`);
    const status = err.response?.status;
    const transient = !status || status === 408 || status === 429 || status >= 500;
    const wrapped = new Error(status
      ? (transient ? 'Indiqator token endpoint is temporarily unavailable' : 'Failed to obtain Indiqator access token')
      : 'Indiqator token endpoint did not respond');
    wrapped.code = transient ? 'EXTERNAL_CRM_ERROR' : 'AUTHENTICATION_FAILED';
    if (err.response) wrapped.response = { status };
    throw wrapped;
  }

  const { access_token, expires_in } = response.data || {};
  if (!access_token) {
    const err = new Error('Indiqator token response did not include an access_token');
    err.code = 'AUTHENTICATION_FAILED';
    throw err;
  }
  const lifetimeSec = Number(expires_in);
  const lifetimeMs = (Number.isFinite(lifetimeSec) && lifetimeSec > 0 ? lifetimeSec : DEFAULT_TOKEN_LIFETIME_SEC) * 1000;
  return { accessToken: access_token, refreshAt: Date.now() + lifetimeMs - Math.min(MAX_REFRESH_MARGIN_MS, lifetimeMs / 2) };
}

/** The cached token while it is fresh; one refresh at a time per integration. */
async function getAccessToken(catalystApp, integration, { forceRefresh = false } = {}) {
  const id = integration.ROWID;
  const cached = tokenCache.get(id);
  if (!forceRefresh && cached && cached.refreshAt > Date.now()) {
    usageContext.countToken('hit');
    return cached.accessToken;
  }
  const existing = inFlightRefreshes.get(id);
  if (existing) return existing;
  const refresh = requestNewToken(catalystApp, integration)
    .then((token) => {
      if (inFlightRefreshes.get(id) === refresh) tokenCache.set(id, token);
      return token.accessToken;
    })
    .finally(() => {
      if (inFlightRefreshes.get(id) === refresh) inFlightRefreshes.delete(id);
    });
  inFlightRefreshes.set(id, refresh);
  return refresh;
}

/**
 * Drops cached state: all of it (token and seller) after a credential or
 * department save, or only `failedToken` after a 401.
 */
function invalidateToken(integrationId, failedToken) {
  if (failedToken !== undefined) {
    if (tokenCache.get(integrationId)?.accessToken === failedToken) tokenCache.delete(integrationId);
    return;
  }
  tokenCache.delete(integrationId);
  inFlightRefreshes.delete(integrationId);
  sellerCache.delete(integrationId);
}

// ------------------------------------------------------------------ requests

function serializeBody(body) {
  if (body === undefined) return undefined;
  let serialized;
  try { serialized = JSON.stringify(body); } catch {
    const err = new Error('Indiqator payload cannot be serialized as JSON');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
    const err = new Error(`Indiqator payload exceeds ${MAX_BODY_BYTES} bytes`);
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }
  return serialized;
}

async function send(catalystApp, integration, { method, path, body }) {
  const url = await assertSafeUrl(`${baseUrlOf(integration)}${path}`);
  const data = serializeBody(body);
  const attempt = (token) => usageContext.trackApiCall(integration.dealer_code, () => axios.request({
    method,
    url: url.toString(),
    ...safeRequestOptions(url),
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(data !== undefined ? { data, maxBodyLength: MAX_BODY_BYTES } : {}),
    timeout: 10000,
  }));

  const token = await getAccessToken(catalystApp, integration);
  try {
    return await attempt(token);
  } catch (err) {
    if (err.response?.status !== 401) throw err;
  }
  // A 401 can be a stale token (rotated or expired early): retry once with a new one.
  invalidateToken(integration.ROWID, token);
  return attempt(await getAccessToken(catalystApp, integration));
}

function rethrow(err, integration, operation, message) {
  if (!err.response && err.code) throw err; // config / credential errors already carry a code
  logger.error('indiqatorAdapter', `${operation} failed for integration ${integration.ROWID} (HTTP ${err.response?.status || 'network error'})`);
  throw wrapError(err, message);
}

function parseBody(response) {
  let body = response?.data;
  if (typeof body === 'string' && body.trim()) {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  return body && typeof body === 'object' ? body : null;
}

/**
 * The dealer department's sellerIdentifier (GET /api/departments/{id}), cached
 * per integration. A department Indiqator does not know for these credentials is
 * a configuration error, not a retry.
 */
async function getSellerIdentifier(catalystApp, integration, { refresh = false } = {}) {
  const departmentId = departmentIdOf(integration);
  const cached = sellerCache.get(integration.ROWID);
  if (!refresh && cached && cached.departmentId === departmentId && cached.expiresAt > Date.now()) {
    return cached.sellerIdentifier;
  }
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'GET', path: `${DEPARTMENTS_PATH}/${encodeURIComponent(departmentId)}` });
  } catch (err) {
    if (err.response?.status === 404) {
      throw configError('Indiqator does not know this department ID for these credentials');
    }
    rethrow(err, integration, 'getDepartment', 'Indiqator department lookup failed');
  }
  const sellerIdentifier = String(parseBody(response)?.sellerIdentifier ?? '').trim();
  if (!sellerIdentifier) throw configError('Indiqator department has no seller identifier');
  sellerCache.set(integration.ROWID, { departmentId, sellerIdentifier, expiresAt: Date.now() + SELLER_CACHE_MS });
  return sellerIdentifier;
}

/** Top-level keys and the keys inside nested objects: names only, never values. */
function describeFields(body) {
  if (!body || typeof body !== 'object') return [];
  const names = [];
  Object.entries(body).forEach(([key, value]) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) Object.keys(value).forEach((inner) => names.push(`${key}.${inner}`));
    else names.push(key);
  });
  return names.sort();
}

/** CreateLeadResponse.leadId (a UUID); nothing else is guessed at. */
function extractExternalLeadId(response) {
  const leadId = parseBody(response)?.leadId;
  return isUuid(leadId) ? String(leadId).trim().toLowerCase() : undefined;
}

function createPath(integration) {
  return String(integration.create_lead_endpoint || DEFAULT_CREATE_PATH).replace(/\/+$/, '');
}

async function createLead(catalystApp, integration, payload) {
  const sellerIdentifier = await getSellerIdentifier(catalystApp, integration);
  const body = nestDottedKeys(payload, 'indiqatorAdapter');
  body.sellerIdentifier = sellerIdentifier;
  logger.info('indiqatorAdapter', `Create lead for dealer ${integration.dealer_code} sends fields: ${describeFields(body).join(', ')}`);
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'POST', path: createPath(integration), body });
  } catch (err) {
    rethrow(err, integration, 'createLead', 'Indiqator rejected the lead create request');
  }
  const result = parseBody(response);
  if (String(result?.status || '').toUpperCase() === 'ERROR') {
    const err = new Error(`Indiqator did not create the lead${result.message ? `: ${String(result.message).slice(0, 200)}` : ''}`);
    err.code = 'EXTERNAL_CRM_ERROR';
    err.response = { status: response.status };
    throw err;
  }
  return { externalLeadId: extractExternalLeadId(response), httpStatus: response.status, raw: response.data };
}

/**
 * Indiqator has no lead-update endpoint: the lead is theirs once created. The
 * update is reported as skipped (crmIntegrationService.recordSkippedUpdate).
 */
async function updateLead(catalystApp, integration, externalLeadId) {
  logger.info('indiqatorAdapter', `Update for dealer ${integration.dealer_code} not sent: Indiqator has no lead-update API`);
  return { externalLeadId, httpStatus: 204, raw: null, skipped: true };
}

async function getLead(catalystApp, integration, externalLeadId) {
  if (!isUuid(externalLeadId)) throw configError('Indiqator getLead needs the Indiqator lead id');
  let response;
  try {
    response = await send(catalystApp, integration, { method: 'GET', path: `${createPath(integration)}/${encodeURIComponent(externalLeadId)}` });
  } catch (err) {
    rethrow(err, integration, 'getLead', 'Indiqator lead read failed');
  }
  return { externalLeadId, httpStatus: response.status, raw: response.data };
}

/**
 * Proves the setup without creating anything: a new token from the saved
 * client id and secret, then the dealer's department read back
 * (GET /api/departments/{id}), which checks the department ID too.
 */
async function testConnection(catalystApp, integration) {
  const start = Date.now();
  departmentIdOf(integration); // a missing department is a configuration error
  try {
    await getAccessToken(catalystApp, integration, { forceRefresh: true });
    await getSellerIdentifier(catalystApp, integration, { refresh: true });
    return { httpStatus: 200, responseTimeMs: Date.now() - start, ok: true };
  } catch (err) {
    if (err.code === 'INVALID_CRM_CONFIGURATION') throw err;
    if (err.code === 'AUTHENTICATION_FAILED' && !err.response) throw err;
    return { httpStatus: err.response?.status || 0, responseTimeMs: Date.now() - start, ok: false };
  }
}

function _resetForTests() {
  tokenCache.clear();
  inFlightRefreshes.clear();
  sellerCache.clear();
}

module.exports = {
  createLead,
  updateLead,
  getLead,
  testConnection,
  capabilities,
  invalidateToken,
  DEFAULT_BASE_URL,
  DEFAULT_CREATE_PATH,
  _resetForTests,
  _test: { classifyIndiqatorError, extractExternalLeadId, wrapError, describeFields, getSellerIdentifier, isUuid },
};
