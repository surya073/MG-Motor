'use strict';

// Star Auto (crm_type STAR_AUTO, Melbourne City MG): adapter and payload rules
// (MG Motor lead exchange API v1.0, 11 Dec 2026;
// data/melbourneCityMgDocs/Star_Auto_MG_Lead_Exchange_API.pdf).
// No request leaves the process: axios is mocked throughout.

const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const crmAdapterFactory = require('../services/integrations/crmAdapterFactory');
const starAutoAdapter = require('../services/integrations/adapters/starAutoAdapter');
const integrationAuthService = require('../services/integrations/integrationAuthService');
const { applyStarAutoPayloadRules, truncateBytes } = require('../services/integrations/adapters/starAutoPayload');
const { FIELD_PRESET, INBOUND_STATUS_PRESET } = require('../services/integrations/adapters/starAutoMappings');
const leadMappingService = require('../services/integrations/leadMappingService');
const pathPolicy = require('../services/integrations/pathPolicyService');
const { buildOutboundPayload, validateIntegrationConfiguration } = require('../services/integrations/outboundPayloadBuilder');
const { connectedCrmLabel } = require('../services/integrations/connectedCrmLabel');
const { verifyWebhook, computeHmac } = require('../services/integrations/webhookVerificationService');
const { isBeforeDealerStudioCutoff } = require('../services/integrations/dealerPushPolicy');

const app = {};
const API_KEY = 'sa-test-key-0123456789';
const LEAD_ID = 'SA-123456';

function integration(overrides = {}) {
  return {
    ROWID: '5001', dealer_code: '654323', crm_type: 'STAR_AUTO', base_url: 'https://8.8.8.8',
    auth_type: 'API_KEY', create_lead_endpoint: starAutoAdapter.DEFAULT_CREATE_PATH, ...overrides,
  };
}

function withKey(t, key = API_KEY) {
  t.mock.method(integrationAuthService, 'getDecryptedCredential', async (_app, _rowId, type) => (type === 'API_KEY' ? key : null));
}

function httpError(status, data) {
  const err = new Error(`Request failed with status code ${status}`);
  err.response = { status, data, headers: {} };
  err.isAxiosError = true;
  return err;
}

function mockHttp(t, api) {
  const calls = [];
  t.mock.method(axios, 'request', async (config) => {
    calls.push(config);
    return api(config, calls.length);
  });
  return calls;
}

const leadRow = {
  crm_record_id: '44707000061114729',
  enquiry_id: '44707000061114729',
  lead_department: 'Sales',
  customer_message: "I'd like to book a test drive on Saturday morning.",
  lead_status: 'Not Contacted',
  nature_of_enquiry: 'Test Drive',
  enquiry_outcome: 'Outcome Pending',
  email_address: 'alex.sample@example.com',
  mobile_number: '0412345678',
  accept_privacy_policy: 'true',
  receive_marketing_updates: 'false',
  first_name: 'Alex',
  last_name: 'Sample',
  postcode: '3000',
  enquiry_model: 'MG ZS',
  enquiry_variant: 'Excite',
  enquiry_powertrain: 'HYBRID+',
  chat_url: 'https://chat.example.com/session/12345',
  chat_transcript: 'Customer: Is the MG ZS available for a test drive this weekend?',
};

function createBody() {
  return buildOutboundPayload(leadRow, FIELD_PRESET, [], { crmType: 'STAR_AUTO', operation: 'create' });
}

// ------------------------------------------------------------ factory / rules

test('factory resolves STAR_AUTO; create and update, no getLead', () => {
  assert.equal(crmAdapterFactory.getAdapter('STAR_AUTO'), starAutoAdapter);
  assert.equal(crmAdapterFactory.supports('STAR_AUTO', 'createLead'), true);
  assert.equal(crmAdapterFactory.supports('STAR_AUTO', 'updateLead'), true);
  assert.equal(crmAdapterFactory.supports('STAR_AUTO', 'getLead'), false);
  assert.equal(connectedCrmLabel({ crm_type: 'STAR_AUTO' }), 'Star Auto');
});

test('every MG status is MG-only for Star Auto (sent raw on create, never mapped)', () => {
  for (const status of ['Not Contacted', 'Contacted', 'Lost Lead']) {
    assert.equal(pathPolicy.isMgOnlyStatusFor(status, 'STAR_AUTO'), true, status);
  }
});

test('the default Star Auto map covers every mandatory MG field; statuses map to MG values', () => {
  const sources = FIELD_PRESET.map((row) => row.source_field);
  assert.deepEqual(leadMappingService.missingDeliveryMappingFields(sources, 'STAR_AUTO'), []);
  const targets = FIELD_PRESET.map((row) => row.target_field);
  assert.equal(leadMappingService.findTargetFieldProblem(targets, { nested: false }), null);
  const mgStatuses = pathPolicy.getMgLeadStatusSet();
  INBOUND_STATUS_PRESET.forEach(({ mg_status }) => assert.ok(mgStatuses.has(mg_status.toLowerCase()), mg_status));
  for (const status of ['New', 'Assigned', 'Contacted', 'Appointment', 'Test drive', 'Quoted', 'Sold', 'Lost', 'Delivered']) {
    assert.ok(INBOUND_STATUS_PRESET.some((row) => row.dealer_status === status), status);
  }
});

test('create body is the 17 agreed fields plus mgLeadId as text', () => {
  const body = createBody();
  assert.deepEqual(body, {
    mgLeadId: '44707000061114729',
    leadDepartment: 'Sales',
    message: "I'd like to book a test drive on Saturday morning.",
    enquiryStatus: 'Not Contacted',
    natureOfEnquiry: 'Test Drive',
    enquiryOutcome: 'Outcome Pending',
    email: 'alex.sample@example.com',
    mobile: '0412345678',
    privacyPolicyAccepted: true,
    receiveMarketingUpdates: false,
    firstName: 'Alex',
    lastName: 'Sample',
    postcode: '3000',
    enquiryModel: 'MG ZS',
    enquiryVariant: 'Excite',
    enquiryPowertrain: 'HYBRID+',
    chatUrl: 'https://chat.example.com/session/12345',
    chatTranscript: 'Customer: Is the MG ZS available for a test drive this weekend?',
  });
  assert.equal(typeof body.mgLeadId, 'string');
});

test('payload rules: MG workflow statuses, blanks and webhook-only names are never sent', () => {
  const out = applyStarAutoPayloadRules(
    { mgLeadId: 'ENQ-1', status: 'x', outcome: 'y', message: '  ', enquiryVariant: '-None-', firstName: ' Alex ' },
    { lead_status: 'Update Pending', enquiry_outcome: '' },
    FIELD_PRESET
  );
  assert.deepEqual(out, { mgLeadId: 'ENQ-1', firstName: 'Alex' });
});

test('payload rules: mgLeadId falls back to the Enquiry ID and must fit Star Auto rules', () => {
  assert.equal(applyStarAutoPayloadRules({}, { enquiry_id: 12345 }, FIELD_PRESET).mgLeadId, '12345');
  assert.equal(applyStarAutoPayloadRules({ mgLeadId: 'has space' }, {}, FIELD_PRESET).mgLeadId, undefined);
  assert.equal(applyStarAutoPayloadRules({ mgLeadId: 'x'.repeat(65) }, {}, FIELD_PRESET).mgLeadId, undefined);
});

test('payload rules: message capped at 2000 characters, transcript at 100 KB', () => {
  const out = applyStarAutoPayloadRules({ mgLeadId: 'E1', message: 'm'.repeat(2500), chatTranscript: 'é'.repeat(60 * 1024) }, {}, FIELD_PRESET);
  assert.equal(out.message.length, 2000);
  assert.ok(Buffer.byteLength(out.chatTranscript) <= 100 * 1024);
  assert.equal(truncateBytes('ab', 10), 'ab');
});

test('integration config: no update endpoint needed; new leads only by default', () => {
  const { missingConfig } = validateIntegrationConfiguration(integration(), FIELD_PRESET, [], 'Not Contacted');
  assert.ok(!missingConfig.includes('update_lead_endpoint'));
  const connected = integration({ connected_at: '2026-12-16 00:00:00' });
  assert.equal(isBeforeDealerStudioCutoff(connected, { assigned_date: '2026-12-01 00:00:00' }), true);
  assert.equal(isBeforeDealerStudioCutoff(connected, { assigned_date: '2026-12-17 00:00:00' }), false);
});

// ------------------------------------------------------------ adapter: create

test('createLead posts to the dealer path with X-API-Key and a Base64 HMAC signature', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 201, data: { leadId: LEAD_ID, mgLeadId: '44707000061114729', duplicate: false, status: 'new' } }));
  const body = createBody();
  const result = await starAutoAdapter.createLead(app, integration(), body);

  assert.equal(result.externalLeadId, LEAD_ID);
  assert.equal(result.httpStatus, 201);
  assert.equal(result.duplicate, false);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://8.8.8.8/api/v1/partners/mg-motor/dealers/654323/leads');
  assert.equal(call.headers['X-API-Key'], API_KEY);
  assert.equal(call.headers.Authorization, undefined);
  const expected = crypto.createHmac('sha256', API_KEY).update(call.data).digest('base64');
  assert.equal(call.headers['X-Signature'], expected);
  assert.deepEqual(JSON.parse(call.data), body);
});

test('createLead: a duplicate (200, duplicate true) returns the same lead', async (t) => {
  withKey(t);
  mockHttp(t, () => ({ status: 200, data: { leadId: LEAD_ID, mgLeadId: '44707000061114729', duplicate: true, status: 'contacted' } }));
  const result = await starAutoAdapter.createLead(app, integration(), createBody());
  assert.equal(result.externalLeadId, LEAD_ID);
  assert.equal(result.duplicate, true);
});

test('createLead: signing can be switched off with STAR_AUTO_SIGN_REQUESTS', async (t) => {
  withKey(t);
  const saved = process.env.STAR_AUTO_SIGN_REQUESTS;
  process.env.STAR_AUTO_SIGN_REQUESTS = 'off';
  t.after(() => { if (saved === undefined) delete process.env.STAR_AUTO_SIGN_REQUESTS; else process.env.STAR_AUTO_SIGN_REQUESTS = saved; });
  const calls = mockHttp(t, () => ({ status: 201, data: { leadId: LEAD_ID } }));
  await starAutoAdapter.createLead(app, integration(), createBody());
  assert.equal(calls[0].headers['X-Signature'], undefined);
  assert.equal(calls[0].headers['X-API-Key'], API_KEY);
});

test('createLead refuses, before sending, a lead Star Auto would refuse', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 201, data: { leadId: LEAD_ID } }));
  const base = createBody();
  for (const change of [
    (b) => { delete b.mgLeadId; },
    (b) => { delete b.firstName; },
    (b) => { b.privacyPolicyAccepted = false; },
    (b) => { delete b.email; delete b.mobile; },
  ]) {
    const body = { ...base };
    change(body);
    await assert.rejects(starAutoAdapter.createLead(app, integration(), body), { code: 'FIELD_MAPPING_INVALID' });
  }
  assert.equal(calls.length, 0);
});

test('createLead: no API key is an authentication failure without a request', async (t) => {
  withKey(t, null);
  const calls = mockHttp(t, () => ({ status: 201, data: { leadId: LEAD_ID } }));
  await assert.rejects(starAutoAdapter.createLead(app, integration(), createBody()), { code: 'AUTHENTICATION_FAILED' });
  assert.equal(calls.length, 0);
});

test('Star Auto error codes are classified and reported without values', async (t) => {
  withKey(t);
  const cases = [
    [httpError(400, { error: 'invalid_payload', issues: [{ field: 'firstName', problem: 'required' }] }), 'FIELD_MAPPING_INVALID', /invalid_payload - firstName: required/],
    [httpError(401, { error: 'unauthorized' }), 'AUTHENTICATION_FAILED', /unauthorized/],
    [httpError(404, { error: 'unknown_dealer' }), 'INVALID_CRM_CONFIGURATION', /unknown_dealer/],
    [httpError(413, { error: 'payload_too_large' }), 'FIELD_MAPPING_INVALID', /payload_too_large/],
    [httpError(429, { error: 'rate_limited' }), 'EXTERNAL_CRM_ERROR', /rate_limited/],
    [httpError(500, { error: 'server_error' }), 'EXTERNAL_CRM_ERROR', /server_error/],
  ];
  for (const [error, code, message] of cases) {
    mockHttp(t, () => { throw error; });
    await assert.rejects(starAutoAdapter.createLead(app, integration(), createBody()), (err) => {
      assert.equal(err.code, code);
      assert.match(err.message, message);
      assert.equal(err.response.status, error.response.status);
      assert.doesNotMatch(err.message, /alex\.sample|0412345678/);
      return true;
    });
    t.mock.restoreAll();
    withKey(t);
  }
});

// ------------------------------------------------------------ adapter: update

test('updateLead PATCHes /leads/{mgLeadId} with only the updatable, non-blank fields', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 200, data: { leadId: LEAD_ID, mgLeadId: '44707000061114729', updated: ['message'] } }));
  const body = { ...createBody(), message: 'New message', chatUrl: '' };
  const result = await starAutoAdapter.updateLead(app, integration(), LEAD_ID, body);
  assert.equal(result.externalLeadId, LEAD_ID);
  const call = calls[0];
  assert.equal(call.method, 'PATCH');
  assert.equal(call.url, 'https://8.8.8.8/api/v1/partners/mg-motor/dealers/654323/leads/44707000061114729');
  const sent = JSON.parse(call.data);
  assert.deepEqual(Object.keys(sent).sort(), ['chatTranscript', 'enquiryPowertrain', 'enquiryVariant', 'message', 'natureOfEnquiry']);
  assert.equal(sent.enquiryStatus, undefined, 'Star Auto owns progress: no status on update');
  assert.equal(sent.chatUrl, undefined, 'an empty value would clear it at Star Auto');
});

test('updateLead: nothing updatable is skipped; no mgLeadId is refused', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 200, data: {} }));
  const skipped = await starAutoAdapter.updateLead(app, integration(), LEAD_ID, { mgLeadId: 'E1', enquiryStatus: 'Contacted' });
  assert.equal(skipped.skipped, true);
  await assert.rejects(starAutoAdapter.updateLead(app, integration(), LEAD_ID, { message: 'x' }), { code: 'FIELD_MAPPING_INVALID' });
  assert.equal(calls.length, 0);
});

test('getLead is unsupported', async () => {
  await assert.rejects(starAutoAdapter.getLead(app, integration(), LEAD_ID), { code: 'UNSUPPORTED_OPERATION' });
});

// ------------------------------------------------------------ connection check

test('testConnection: not_found on a probe id proves the key and dealer code', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => { throw httpError(404, { error: 'not_found' }); });
  const result = await starAutoAdapter.testConnection(app, integration());
  assert.equal(result.ok, true);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'https://8.8.8.8/api/v1/partners/mg-motor/dealers/654323/leads/mg-connection-check');
  assert.equal(calls[0].data, undefined);
  assert.equal(calls[0].headers['X-Signature'], undefined);
});

test('testConnection: unknown dealer, bad key or disabled exchange fail', async (t) => {
  withKey(t);
  for (const [status, error] of [[404, 'unknown_dealer'], [401, 'unauthorized'], [403, 'disabled']]) {
    mockHttp(t, () => { throw httpError(status, { error }); });
    const result = await starAutoAdapter.testConnection(app, integration());
    assert.equal(result.ok, false, error);
    assert.equal(result.httpStatus, status);
    t.mock.restoreAll();
    withKey(t);
  }
});

test('the dealer code is URL-encoded into the path; a fixed path is used as given', () => {
  const { leadsPath, leadPath } = starAutoAdapter._test;
  assert.equal(leadsPath(integration({ dealer_code: 'A B' })), '/api/v1/partners/mg-motor/dealers/A%20B/leads');
  assert.equal(leadsPath(integration({ create_lead_endpoint: '/custom/leads/' })), '/custom/leads');
  assert.equal(leadPath(integration(), 'a:b'), '/api/v1/partners/mg-motor/dealers/654323/leads/a%3Ab');
  assert.throws(() => leadsPath(integration({ dealer_code: '' })), { code: 'INVALID_CRM_CONFIGURATION' });
});

// ------------------------------------------------------------ inbound signature

test('webhooks from Star Auto: Base64 or hex HMAC X-Signature with the dealer webhook secret', async (t) => {
  const secret = 'dealer-webhook-secret-0123456789';
  t.mock.method(integrationAuthService, 'getDecryptedCredential', async () => secret);
  const hooked = { ROWID: '5001', dealer_code: '654323', crm_type: 'STAR_AUTO', webhook_enabled: true };
  const body = Buffer.from(JSON.stringify({ mgLeadId: '44707000061114729', leadId: LEAD_ID, status: 'Contacted' }));
  const base64 = crypto.createHmac('sha256', secret).update(body).digest('base64');
  assert.equal((await verifyWebhook({}, hooked, body, { 'x-signature': base64 })).ok, true);
  assert.equal((await verifyWebhook({}, hooked, body, { 'x-signature': computeHmac(secret, body) })).ok, true);
  assert.equal((await verifyWebhook({}, hooked, body, { 'x-webhook-token': secret })).ok, true);
  const wrong = crypto.createHmac('sha256', 'other').update(body).digest('base64');
  assert.equal((await verifyWebhook({}, hooked, body, { 'x-signature': wrong })).ok, false);
});

test('the Dealer CRM page Star Auto default maps mirror the backend presets', () => {
  const fs = require('fs');
  const path = require('path');
  const ui = fs.readFileSync(path.join(__dirname, '../../../mg-motor-web/src/pages/Dealers/crmConfig/constants.js'), 'utf8');
  const fieldBlock = ui.slice(ui.indexOf('const STAR_AUTO_DEFAULT_FIELD_MAPPINGS'), ui.indexOf('const STAR_AUTO_DEFAULT_STATUS_MAPPINGS'));
  const uiFields = [...fieldBlock.matchAll(/source_field: "([^"]+)", target_field: "([^"]+)"/g)].map(([, s, t]) => `${s}->${t}`);
  assert.deepEqual(uiFields, FIELD_PRESET.map((row) => `${row.source_field}->${row.target_field}`));
  const statusBlock = ui.slice(ui.indexOf('const STAR_AUTO_DEFAULT_STATUS_MAPPINGS'), ui.indexOf('const STAR_AUTO_BASE_URL'));
  const uiStatus = [...statusBlock.matchAll(/source_status: "([^"]+)", target_status: "([^"]+)", inbound_only: true/g)]
    .map(([, mg, dealer]) => ({ dealer_status: dealer, mg_status: mg }));
  assert.deepEqual(uiStatus, INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({ dealer_status, mg_status })));
});

test('the Dealer CRM page shows the same Star Auto create and update paths as the backend', () => {
  const fs = require('fs');
  const path = require('path');
  const { DEFAULT_CREATE_PATH, DEFAULT_UPDATE_PATH, _test } = require('../services/integrations/adapters/starAutoAdapter');
  const ui = fs.readFileSync(path.join(__dirname, '../../../mg-motor-web/src/pages/Dealers/crmConfig/constants.js'), 'utf8');
  assert.equal(ui.match(/const STAR_AUTO_CREATE_PATH = "([^"]+)"/)[1], DEFAULT_CREATE_PATH);
  assert.equal(ui.match(/const STAR_AUTO_UPDATE_PATH = "([^"]+)"/)[1], DEFAULT_UPDATE_PATH);
  // The adapter's real update URL is the same path with both placeholders filled in.
  assert.equal(
    _test.leadPath({ dealer_code: '654323' }, '44707000061114729'),
    DEFAULT_UPDATE_PATH.replace('{dealerCode}', '654323').replace('{mgLeadId}', '44707000061114729'),
  );
});
