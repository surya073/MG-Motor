'use strict';

// Digital Dealer (crm_type DIGITAL_DEALER, Metis CRM): adapter and payload rules
// (Lead API for MG Lead Exchange v1.0 and requirements workbook, 19 Dec 2026;
// data/digitalDealerDocs/). No request leaves the process: axios is mocked throughout.

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const crmAdapterFactory = require('../services/integrations/crmAdapterFactory');
const digitalDealerAdapter = require('../services/integrations/adapters/digitalDealerAdapter');
const integrationAuthService = require('../services/integrations/integrationAuthService');
const { applyDigitalDealerPayloadRules } = require('../services/integrations/adapters/digitalDealerPayload');
const { FIELD_PRESET, INBOUND_STATUS_PRESET } = require('../services/integrations/adapters/digitalDealerMappings');
const leadMappingService = require('../services/integrations/leadMappingService');
const pathPolicy = require('../services/integrations/pathPolicyService');
const { buildOutboundPayload, validateIntegrationConfiguration } = require('../services/integrations/outboundPayloadBuilder');
const { connectedCrmLabel } = require('../services/integrations/connectedCrmLabel');
const { isBeforeDealerStudioCutoff } = require('../services/integrations/dealerPushPolicy');

const app = {};
const API_KEY = 'dd-test-key-0123456789';
const LEAD_ID = '9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d';
const MG_LEAD_ID = '44707000061114729';

function integration(overrides = {}) {
  return {
    ROWID: '6001', dealer_code: 'MG4810', crm_type: 'DIGITAL_DEALER', base_url: 'https://8.8.8.8',
    auth_type: 'API_KEY', create_lead_endpoint: digitalDealerAdapter.DEFAULT_CREATE_PATH, ...overrides,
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
  crm_record_id: MG_LEAD_ID,
  enquiry_id: MG_LEAD_ID,
  dealer_code: 'MG4810',
  lead_department: 'Sales',
  customer_message: 'Can I book a test drive on Saturday?',
  lead_status: 'Not Contacted',
  nature_of_enquiry: 'Test Drive',
  enquiry_outcome: 'Outcome Pending',
  email_address: 'jane.smith@example.com',
  mobile_number: '0412345678',
  accept_privacy_policy: 'true',
  receive_marketing_updates: 'false',
  first_name: 'Jane',
  last_name: 'Smith',
  postcode: '4810',
  enquiry_model: 'MG ZS',
  enquiry_variant: 'Excite',
  enquiry_powertrain: 'MG ZS',
  chat_url: 'https://chat.example.com/session/12345',
  chat_transcript: 'Customer: Is the MG ZS available for a test drive this weekend?',
};

function createBody() {
  return buildOutboundPayload(leadRow, FIELD_PRESET, [], { crmType: 'DIGITAL_DEALER', operation: 'create' });
}

// ------------------------------------------------------------ factory / rules

test('factory resolves DIGITAL_DEALER; create and update, no getLead', () => {
  assert.equal(crmAdapterFactory.getAdapter('DIGITAL_DEALER'), digitalDealerAdapter);
  assert.equal(crmAdapterFactory.supports('DIGITAL_DEALER', 'createLead'), true);
  assert.equal(crmAdapterFactory.supports('DIGITAL_DEALER', 'updateLead'), true);
  assert.equal(crmAdapterFactory.supports('DIGITAL_DEALER', 'getLead'), false);
  assert.equal(connectedCrmLabel({ crm_type: 'DIGITAL_DEALER' }), 'Digital Dealer');
});

test('every MG status is MG-only for Digital Dealer (Metis sets its own stage)', () => {
  for (const status of ['Not Contacted', 'Contacted', 'Lost Lead']) {
    assert.equal(pathPolicy.isMgOnlyStatusFor(status, 'DIGITAL_DEALER'), true, status);
  }
});

test('the default map covers every mandatory MG field; Metis stages map to MG statuses', () => {
  const sources = FIELD_PRESET.map((row) => row.source_field);
  assert.deepEqual(leadMappingService.missingDeliveryMappingFields(sources, 'DIGITAL_DEALER'), []);
  const targets = FIELD_PRESET.map((row) => row.target_field);
  assert.equal(leadMappingService.findTargetFieldProblem(targets, { nested: false }), null);
  const mgStatuses = pathPolicy.getMgLeadStatusSet();
  INBOUND_STATUS_PRESET.forEach(({ mg_status }) => assert.ok(mgStatuses.has(mg_status.toLowerCase()), mg_status));
  // All ten Metis stages, as the statuses document names them.
  assert.equal(INBOUND_STATUS_PRESET.length, 10);
  assert.equal(new Set(INBOUND_STATUS_PRESET.map((row) => row.dealer_status)).size, 10);
});

test('Metis stages translate inbound, with the em dash or a plain hyphen', () => {
  // Stored dealer -> MG rows: source = dealer status, target = MG status.
  const rows = INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({
    source_status: dealer_status, target_status: mg_status, direction: 'EXTERNAL_TO_ZOHO',
  }));
  const inbound = (value) => leadMappingService.mapStatus(value, rows, 'EXTERNAL_TO_ZOHO');
  assert.equal(inbound('New'), 'Not Contacted');
  assert.equal(inbound('Over and out'), 'Contacted', 'not final at Metis, so not Lost');
  assert.equal(inbound('Confirmed over and out'), 'Lost Lead');
  assert.equal(inbound('Not workable \u2014 no contact'), 'Dropped');
  assert.equal(inbound('Not workable - no contact'), 'Dropped');
  assert.equal(inbound('Sold \u2013 awaiting delivery'), 'Contacted');
  assert.equal(inbound('Not workable'), 'Not Qualified');
});

test('create body: MG field names, mgLeadId as text, no status or outcome', () => {
  assert.deepEqual(createBody(), {
    mgLeadId: MG_LEAD_ID,
    Lead_Department: 'Sales',
    Message: 'Can I book a test drive on Saturday?',
    Nature_of_enquiry: 'Test Drive',
    Email: 'jane.smith@example.com',
    Mobile: '0412345678',
    Accept_Privacy_Polic: true,
    Receive_Offers_Updates: false,
    First_Name: 'Jane',
    Last_Name: 'Smith',
    Postcode: '4810',
    Enquiry_Model: 'MG ZS',
    Variant: 'Excite',
    Enquiry_Powertrain: 'MG ZS',
    Chat_URL: 'https://chat.example.com/session/12345',
    Chat_Transcript: 'Customer: Is the MG ZS available for a test drive this weekend?',
  });
});

test('payload rules: blanks, webhook-only names and a mapped dealerId are never sent', () => {
  const out = applyDigitalDealerPayloadRules(
    { mgLeadId: 'ENQ-1', status: 'x', outcome: 'y', dealerId: 'OTHER', Message: '  ', Variant: '-None-', First_Name: ' Jane ' },
    {},
    FIELD_PRESET
  );
  assert.deepEqual(out, { mgLeadId: 'ENQ-1', First_Name: 'Jane' });
});

test('payload rules: mgLeadId falls back to the Enquiry ID; message capped at 2000', () => {
  assert.equal(applyDigitalDealerPayloadRules({}, { enquiry_id: 12345 }, FIELD_PRESET).mgLeadId, '12345');
  assert.equal(applyDigitalDealerPayloadRules({ mgLeadId: 'has space' }, {}, FIELD_PRESET).mgLeadId, undefined);
  assert.equal(applyDigitalDealerPayloadRules({ mgLeadId: 'E1', Message: 'm'.repeat(2500) }, {}, FIELD_PRESET).Message.length, 2000);
});

test('integration config: no update endpoint needed; new leads only by default', () => {
  const { missingConfig } = validateIntegrationConfiguration(integration(), FIELD_PRESET, [], 'Not Contacted');
  assert.ok(!missingConfig.includes('update_lead_endpoint'));
  const connected = integration({ connected_at: '2026-12-21 00:00:00' });
  assert.equal(isBeforeDealerStudioCutoff(connected, { assigned_date: '2026-12-01 00:00:00' }), true);
  assert.equal(isBeforeDealerStudioCutoff(connected, { assigned_date: '2026-12-22 00:00:00' }), false);
});

// ------------------------------------------------------------ adapter: create

test('createLead posts to /api/v1/leads/ingest with X-API-Key and dealerId from the connection', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 202, data: { lead_id: LEAD_ID, mgLeadId: MG_LEAD_ID, status: 'accepted', received_at: '2026-12-19T07:30:01+10:00' } }));
  const body = createBody();
  const result = await digitalDealerAdapter.createLead(app, integration(), body);

  assert.equal(result.externalLeadId, LEAD_ID);
  assert.equal(result.httpStatus, 202);
  assert.equal(result.duplicate, false);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://8.8.8.8/api/v1/leads/ingest');
  assert.equal(call.headers['X-API-Key'], API_KEY);
  assert.equal(call.headers.Authorization, undefined);
  assert.equal(call.headers['X-Signature'], undefined);
  assert.equal(call.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(call.timeout, 10000);
  assert.deepEqual(JSON.parse(call.data), { ...body, dealerId: 'MG4810' });
});

test('createLead: a resend (200) returns the original lead_id', async (t) => {
  withKey(t);
  mockHttp(t, () => ({ status: 200, data: { lead_id: LEAD_ID, mgLeadId: MG_LEAD_ID, status: 'accepted' } }));
  const result = await digitalDealerAdapter.createLead(app, integration(), createBody());
  assert.equal(result.externalLeadId, LEAD_ID);
  assert.equal(result.duplicate, true);
});

test('createLead refuses, before sending, a lead Digital Dealer would refuse', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 202, data: { lead_id: LEAD_ID } }));
  const base = createBody();
  for (const change of [
    (b) => { delete b.mgLeadId; },
    (b) => { delete b.First_Name; },
    (b) => { delete b.Email; delete b.Mobile; },
  ]) {
    const body = { ...base };
    change(body);
    await assert.rejects(digitalDealerAdapter.createLead(app, integration(), body), { code: 'FIELD_MAPPING_INVALID' });
  }
  // Mobile alone is enough; privacy consent is not required by Digital Dealer.
  const { Email, Accept_Privacy_Polic, ...mobileOnly } = base;
  await digitalDealerAdapter.createLead(app, integration(), mobileOnly);
  assert.equal(calls.length, 1);
});

test('createLead: no API key, base URL or dealer code fails without a request', async (t) => {
  const calls = mockHttp(t, () => ({ status: 202, data: { lead_id: LEAD_ID } }));
  withKey(t, null);
  await assert.rejects(digitalDealerAdapter.createLead(app, integration(), createBody()), { code: 'AUTHENTICATION_FAILED' });
  t.mock.restoreAll();
  withKey(t);
  mockHttp(t, () => ({ status: 202, data: { lead_id: LEAD_ID } }));
  await assert.rejects(digitalDealerAdapter.createLead(app, integration({ base_url: '' }), createBody()), { code: 'INVALID_CRM_CONFIGURATION' });
  await assert.rejects(digitalDealerAdapter.createLead(app, integration({ dealer_code: '' }), createBody()), { code: 'INVALID_CRM_CONFIGURATION' });
  assert.equal(calls.length, 0);
});

test('Digital Dealer error codes are classified and reported without values', async (t) => {
  withKey(t);
  const err = (code, message) => ({ error: { code, message } });
  const cases = [
    [httpError(400, err('LI-005', 'Neither Email nor Mobile is present')), 'FIELD_MAPPING_INVALID', /LI-005 - Neither Email nor Mobile/],
    [httpError(401, err('LI-003', 'API key or signature is wrong')), 'AUTHENTICATION_FAILED', /LI-003/],
    [httpError(404, err('LI-006', 'Dealer code is not enabled')), 'INVALID_CRM_CONFIGURATION', /LI-006/],
    [httpError(422, err('LI-007', 'Field Lead_Status may not be updated')), 'FIELD_MAPPING_INVALID', /Lead_Status/],
    [httpError(429, err('LI-004', 'Rate limit reached')), 'EXTERNAL_CRM_ERROR', /LI-004/],
    [httpError(503, err('INTERNAL_ERROR', 'Try again')), 'EXTERNAL_CRM_ERROR', /INTERNAL_ERROR/],
  ];
  for (const [error, code, message] of cases) {
    mockHttp(t, () => { throw error; });
    await assert.rejects(digitalDealerAdapter.createLead(app, integration(), createBody()), (e) => {
      assert.equal(e.code, code);
      assert.match(e.message, message);
      assert.equal(e.response.status, error.response.status);
      assert.doesNotMatch(e.message, /jane\.smith|0412345678/);
      return true;
    });
    t.mock.restoreAll();
    withKey(t);
  }
});

// ------------------------------------------------------------ adapter: update

test('updateLead PATCHes /leads/reference/{mgLeadId} with only permitted fields plus lastUpdated', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 200, data: { lead_id: LEAD_ID, applied: ['Message'] } }));
  const body = { ...createBody(), Message: 'New message', Postcode: '' };
  const result = await digitalDealerAdapter.updateLead(app, integration(), LEAD_ID, body);
  assert.equal(result.externalLeadId, LEAD_ID);
  const call = calls[0];
  assert.equal(call.method, 'PATCH');
  assert.equal(call.url, `https://8.8.8.8/api/v1/leads/reference/${MG_LEAD_ID}`);
  const sent = JSON.parse(call.data);
  assert.deepEqual(Object.keys(sent).sort(), [
    'Accept_Privacy_Polic', 'Email', 'Enquiry_Model', 'Enquiry_Powertrain', 'First_Name', 'Last_Name', 'Lead_Department',
    'Message', 'Mobile', 'Nature_of_enquiry', 'Receive_Offers_Updates', 'Variant', 'lastUpdated',
  ]);
  assert.equal(sent.Message, 'New message');
  assert.equal(sent.mgLeadId, undefined, 'the reference is in the path');
  assert.equal(sent.Chat_URL, undefined, 'not a field MG may update (422)');
  assert.match(sent.lastUpdated, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
});

test('updateLead: nothing updatable is skipped; no mgLeadId is refused', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => ({ status: 200, data: {} }));
  const skipped = await digitalDealerAdapter.updateLead(app, integration(), LEAD_ID, { mgLeadId: 'E1', Chat_URL: 'https://x' });
  assert.equal(skipped.skipped, true);
  await assert.rejects(digitalDealerAdapter.updateLead(app, integration(), LEAD_ID, { Message: 'x' }), { code: 'FIELD_MAPPING_INVALID' });
  assert.equal(calls.length, 0);
});

test('updateLead: 404 means no lead with that mgLeadId', async (t) => {
  withKey(t);
  mockHttp(t, () => { throw httpError(404, { error: { code: 'LI-006', message: 'No lead has that mgLeadId' } }); });
  await assert.rejects(digitalDealerAdapter.updateLead(app, integration(), LEAD_ID, { mgLeadId: MG_LEAD_ID, Message: 'x' }), { code: 'NOT_FOUND' });
});

test('getLead is unsupported', async () => {
  await assert.rejects(digitalDealerAdapter.getLead(app, integration(), LEAD_ID), { code: 'UNSUPPORTED_OPERATION' });
});

test('lastUpdated is ISO 8601 with the project offset (AEDT in summer, AEST in winter)', () => {
  const { isoWithOffset } = digitalDealerAdapter._test;
  assert.equal(isoWithOffset(Date.parse('2026-12-18T21:30:00Z'), 'Australia/Sydney'), '2026-12-19T08:30:00+11:00');
  assert.equal(isoWithOffset(Date.parse('2026-06-18T21:30:00Z'), 'Australia/Sydney'), '2026-06-19T07:30:00+10:00');
  assert.equal(isoWithOffset(Date.parse('2026-06-18T21:30:00Z'), 'UTC'), '2026-06-18T21:30:00+00:00');
});

// ------------------------------------------------------------ connection check

test('testConnection: 404 on a probe mgLeadId proves the base URL and key', async (t) => {
  withKey(t);
  const calls = mockHttp(t, () => { throw httpError(404, { error: { code: 'LI-006', message: 'not found' } }); });
  const result = await digitalDealerAdapter.testConnection(app, integration());
  assert.equal(result.ok, true);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'https://8.8.8.8/api/v1/leads/reference/mg-connection-check');
  assert.equal(calls[0].data, undefined);
});

test('testConnection: a wrong key or a server error fails', async (t) => {
  withKey(t);
  for (const [status, code] of [[401, 'LI-003'], [500, 'INTERNAL_ERROR']]) {
    mockHttp(t, () => { throw httpError(status, { error: { code, message: 'x' } }); });
    const result = await digitalDealerAdapter.testConnection(app, integration());
    assert.equal(result.ok, false, code);
    assert.equal(result.httpStatus, status);
    assert.equal(result.error, code);
    t.mock.restoreAll();
    withKey(t);
  }
});

// ------------------------------------------------------------ portal mirror

test('the Dealer CRM page Digital Dealer default maps and paths mirror the backend', () => {
  const fs = require('fs');
  const path = require('path');
  const ui = fs.readFileSync(path.join(__dirname, '../../../mg-motor-web/src/pages/Dealers/crmConfig/constants.js'), 'utf8');
  const unescape = (s) => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const fieldBlock = ui.slice(ui.indexOf('const DIGITAL_DEALER_DEFAULT_FIELD_MAPPINGS'), ui.indexOf('const DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS'));
  const uiFields = [...fieldBlock.matchAll(/source_field: "([^"]+)", target_field: "([^"]+)"/g)].map(([, s, t]) => `${s}->${t}`);
  assert.deepEqual(uiFields, FIELD_PRESET.map((row) => `${row.source_field}->${row.target_field}`));
  const statusBlock = ui.slice(ui.indexOf('const DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS'), ui.indexOf('const DIGITAL_DEALER_CREATE_PATH'));
  const uiStatus = [...statusBlock.matchAll(/source_status: "([^"]+)", target_status: "([^"]+)", inbound_only: true/g)]
    .map(([, mg, dealer]) => ({ dealer_status: unescape(dealer), mg_status: mg }));
  assert.deepEqual(uiStatus, INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({ dealer_status, mg_status })));
  assert.equal(ui.match(/const DIGITAL_DEALER_CREATE_PATH = "([^"]+)"/)[1], digitalDealerAdapter.DEFAULT_CREATE_PATH);
  assert.equal(ui.match(/const DIGITAL_DEALER_UPDATE_PATH = "([^"]+)"/)[1], digitalDealerAdapter.DEFAULT_UPDATE_PATH);
});
