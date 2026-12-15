'use strict';

// Indiqator / LeadDriver (crm_type INDIQATOR): adapter and payload rules
// (LeadDriver Leads API v1; data/indiqatorDocs/Indiqator_API_Documentation.pdf).
// No request leaves the process: axios is mocked throughout.

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const crmAdapterFactory = require('../services/integrations/crmAdapterFactory');
const indiqatorAdapter = require('../services/integrations/adapters/indiqatorAdapter');
const integrationAuthService = require('../services/integrations/integrationAuthService');
const {
  applyIndiqatorPayloadRules, enquiryTypeFor, powerTrainFor, requestIdentifier,
} = require('../services/integrations/adapters/indiqatorPayload');
const { FIELD_PRESET } = require('../services/integrations/adapters/indiqatorMappings');
const leadMappingService = require('../services/integrations/leadMappingService');
const pathPolicy = require('../services/integrations/pathPolicyService');
const { buildOutboundPayload, validateIntegrationConfiguration } = require('../services/integrations/outboundPayloadBuilder');
const { connectedCrmLabel } = require('../services/integrations/connectedCrmLabel');

const app = {};
const DEPARTMENT_ID = '06ec3388-4d3a-482d-9239-c1c138e959ab';
const SELLER_ID = '8e36af7c-d5ad-c790-a8ae-84e1a58b9ede';
const LEAD_ID = '4fcaf731-9989-45dd-95c0-eb3916576228';

function integration(overrides = {}) {
  return {
    ROWID: '4001', dealer_code: 'IQ001', crm_type: 'INDIQATOR', base_url: 'https://8.8.8.8',
    create_lead_endpoint: '/api/leads', indiqator_department_id: DEPARTMENT_ID, ...overrides,
  };
}

function withCredentials(t, { id = 'client-123', secret = 'secret-xyz' } = {}) {
  t.mock.method(integrationAuthService, 'getDecryptedCredential', async (_app, _rowId, type) => {
    if (type === 'INDIQATOR_CLIENT_ID') return id;
    if (type === 'INDIQATOR_CLIENT_SECRET') return secret;
    return null;
  });
}

function httpError(status, data, headers = {}) {
  const err = new Error(`Request failed with status code ${status}`);
  err.response = { status, data, headers };
  return err;
}

function defaultApi(config) {
  if (config.method === 'GET' && config.url.includes('/api/departments/')) {
    return { status: 200, data: { sellerIdentifier: SELLER_ID, department: { departmentId: DEPARTMENT_ID } } };
  }
  if (config.method === 'POST') {
    return { status: 201, data: { leadId: LEAD_ID, status: 'CREATED', requestId: JSON.parse(config.data).identifier } };
  }
  return { status: 200, data: { id: LEAD_ID } };
}

function mockHttp(t, { token = () => ({ status: 200, data: { access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600 } }), api = defaultApi } = {}) {
  indiqatorAdapter._resetForTests();
  const tokenCalls = [];
  const apiCalls = [];
  t.mock.method(axios, 'post', async (url, body, config) => {
    tokenCalls.push({ url, body, config });
    return token(tokenCalls.length);
  });
  t.mock.method(axios, 'request', async (config) => {
    apiCalls.push(config);
    return api(config, apiCalls.length);
  });
  return { tokenCalls, apiCalls };
}

const leadRow = {
  crm_record_id: '5725767000012345678',
  enquiry_id: 'ENQ-1001',
  nature_of_enquiry: 'Test Drive',
  lead_department: 'Sales',
  enquiry_model: 'MG4',
  enquiry_variant: 'Excite 51',
  enquiry_powertrain: 'EV',
  receive_marketing_updates: 'true',
  accept_privacy_policy: 'true',
};

function mappedPayload() {
  return {
    'customerInformation.firstName': 'Jane',
    'customerInformation.lastName': 'Citizen',
    'customerInformation.contactMethods.Email': 'jane@example.com',
    'customerInformation.contactMethods.MobilePhone': '0400000000',
    'customerInformation.postcode': '2000',
    comments: 'Keen to drive the MG4',
    'vehicleOfInterest.model': 'MG4',
    'vehicleOfInterest.variant': 'Excite 51',
    'vehicleOfInterest.powerTrainType': 'EV',
    externalEnquiryId: 'ENQ-1001',
    enquiryType: 'Test Drive',
    status: 'Not Contacted',
  };
}

// ------------------------------------------------------------ factory / rules

test('factory resolves INDIQATOR; create only, no read or update yet', () => {
  assert.equal(crmAdapterFactory.getAdapter('INDIQATOR'), indiqatorAdapter);
  assert.equal(crmAdapterFactory.supports('INDIQATOR', 'createLead'), true);
  assert.equal(crmAdapterFactory.supports('INDIQATOR', 'getLead'), false);
  assert.equal(crmAdapterFactory.supports('INDIQATOR', 'updateLead'), false);
  assert.equal(connectedCrmLabel({ crm_type: 'INDIQATOR' }), 'Indiqator');
});

test('every MG status is MG-only for Indiqator (Indiqator owns lead progress)', () => {
  for (const status of ['Not Contacted', 'Contacted', 'Lost Lead']) {
    assert.equal(pathPolicy.isMgOnlyStatusFor(status, 'INDIQATOR'), true, status);
  }
});

test('the default Indiqator map covers every mandatory MG field', () => {
  const sources = FIELD_PRESET.map((row) => row.source_field);
  assert.deepEqual(leadMappingService.missingDeliveryMappingFields(sources, 'INDIQATOR'), []);
  const targets = FIELD_PRESET.map((row) => row.target_field);
  assert.equal(leadMappingService.findTargetFieldProblem(targets, { nested: true }), null);
});

test('request identifier is a stable UUIDv4 per MG lead', () => {
  const a = requestIdentifier('5725767000012345678');
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(requestIdentifier('5725767000012345678'), a);
  assert.notEqual(requestIdentifier('5725767000012345679'), a);
});

test('enquiry type and powertrain follow MG values', () => {
  assert.equal(enquiryTypeFor({ nature_of_enquiry: 'Test Drive' }), 'APPOINTMENT');
  assert.equal(enquiryTypeFor({ nature_of_enquiry: 'Finance Enquiry' }), 'FINANCE');
  assert.equal(enquiryTypeFor({ nature_of_enquiry: 'Product Enquiry' }), 'VEHICLE');
  assert.equal(enquiryTypeFor({ lead_department: 'Service' }), 'SERVICE');
  assert.equal(enquiryTypeFor({ nature_of_enquiry: 'Other' }), 'GENERAL');
  assert.equal(enquiryTypeFor({ nature_of_enquiry: 'Other', enquiry_model: 'ZS' }), 'VEHICLE');
  assert.equal(powerTrainFor('EV'), 'Bev');
  assert.equal(powerTrainFor('Plug-in Hybrid'), 'Phev');
  assert.equal(powerTrainFor('Hybrid'), 'Hev');
  assert.equal(powerTrainFor('Petrol'), 'Ice');
  assert.equal(powerTrainFor('Something'), undefined);
});

test('payload rules build a CreateLeadCommand shape', () => {
  const out = applyIndiqatorPayloadRules(mappedPayload(), leadRow, FIELD_PRESET);
  assert.equal(out.identifier, requestIdentifier(leadRow.crm_record_id));
  assert.equal(out.enquirySource, 'Manufacturer');
  assert.equal(out.enquiryType, 'APPOINTMENT');
  assert.equal(out['appointment.type'], 'TEST_DRIVE_APPT');
  assert.deepEqual(out['customerInformation.contactMethods'], [
    { type: 'Email', value: 'jane@example.com' },
    { type: 'MobilePhone', value: '0400000000' },
  ]);
  assert.equal(out['customerInformation.contactMethods.Email'], undefined);
  assert.equal(out['vehicleOfInterest.make'], 'MG');
  assert.equal(out['vehicleOfInterest.vehicleType'], 'New');
  assert.equal(out['vehicleOfInterest.powerTrainType'], 'Bev');
  assert.equal(out.status, undefined, 'no MG status is sent');
  assert.equal(out.sellerIdentifier, undefined, 'seller is added by the adapter');
  assert.deepEqual(out.additionalInformation, {
    'MG Enquiry ID': 'ENQ-1001',
    'Nature of Enquiry': 'Test Drive',
    'Lead Department': 'Sales',
    Variant: 'Excite 51',
    Powertrain: 'EV',
    'Marketing Opt-in': 'Yes',
    'Privacy Policy Accepted': 'Yes',
  });
});

test('payload rules: surname only becomes the first name; no contact is refused', () => {
  const payload = mappedPayload();
  delete payload['customerInformation.firstName'];
  const out = applyIndiqatorPayloadRules(payload, leadRow, FIELD_PRESET);
  assert.equal(out['customerInformation.firstName'], 'Citizen');
  assert.equal(out['customerInformation.lastName'], undefined);

  const noContact = mappedPayload();
  delete noContact['customerInformation.contactMethods.Email'];
  delete noContact['customerInformation.contactMethods.MobilePhone'];
  assert.throws(() => applyIndiqatorPayloadRules(noContact, leadRow, FIELD_PRESET), { code: 'FIELD_MAPPING_INVALID' });
});

test('outbound builder applies the Indiqator rules and needs a department id', () => {
  const lead = {
    ...leadRow, first_name: 'Jane', last_name: 'Citizen', email_address: 'jane@example.com',
    mobile_number: '0400000000', postcode: '2000', customer_message: 'Hi', lead_status: 'Not Contacted',
  };
  const payload = buildOutboundPayload(lead, FIELD_PRESET, [], { crmType: 'INDIQATOR', operation: 'create' });
  assert.equal(payload.enquiryType, 'APPOINTMENT');
  assert.equal(payload['customerInformation.firstName'], 'Jane');
  assert.equal(payload.status, undefined);

  const { missingConfig: missing } = validateIntegrationConfiguration(integration({ indiqator_department_id: '' }), FIELD_PRESET, [], 'Not Contacted');
  assert.ok(missing.includes('indiqator_department_id'));
  assert.ok(!missing.includes('update_lead_endpoint'));
  assert.deepEqual(validateIntegrationConfiguration(integration(), FIELD_PRESET, [], 'Not Contacted'), { valid: true, missingConfig: [] });
});

// ------------------------------------------------------------ adapter

test('createLead: token, department lookup, then POST /api/leads with the seller', async (t) => {
  withCredentials(t);
  const { tokenCalls, apiCalls } = mockHttp(t);
  const payload = applyIndiqatorPayloadRules(mappedPayload(), leadRow, FIELD_PRESET);
  const result = await indiqatorAdapter.createLead(app, integration(), payload);

  assert.equal(result.externalLeadId, LEAD_ID);
  assert.equal(result.httpStatus, 201);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].url, 'https://8.8.8.8/oauth/token');
  assert.deepEqual(JSON.parse(tokenCalls[0].body), { grant_type: 'client_credentials', client_id: 'client-123', client_secret: 'secret-xyz' });

  assert.equal(apiCalls.length, 2);
  assert.equal(apiCalls[0].method, 'GET');
  assert.equal(apiCalls[0].url, `https://8.8.8.8/api/departments/${DEPARTMENT_ID}`);
  assert.equal(apiCalls[1].method, 'POST');
  assert.equal(apiCalls[1].url, 'https://8.8.8.8/api/leads');
  assert.equal(apiCalls[1].headers.Authorization, 'Bearer tok-1');
  const body = JSON.parse(apiCalls[1].data);
  assert.equal(body.sellerIdentifier, SELLER_ID);
  assert.equal(body.customerInformation.firstName, 'Jane');
  assert.deepEqual(body.customerInformation.contactMethods[0], { type: 'Email', value: 'jane@example.com' });
  assert.equal(body.vehicleOfInterest.make, 'MG');
  assert.equal(body.appointment.type, 'TEST_DRIVE_APPT');

  // The token and seller are cached: a second lead is one request.
  await indiqatorAdapter.createLead(app, integration(), payload);
  assert.equal(tokenCalls.length, 1);
  assert.equal(apiCalls.length, 3);
});

test('createLead: ALREADY_PROCESSED returns the same lead id; ERROR throws', async (t) => {
  withCredentials(t);
  let status = 'ALREADY_PROCESSED';
  mockHttp(t, {
    api: (config) => (config.method === 'POST'
      ? { status: 201, data: { leadId: LEAD_ID, status, message: 'Duplicate' } }
      : defaultApi(config)),
  });
  const payload = applyIndiqatorPayloadRules(mappedPayload(), leadRow, FIELD_PRESET);
  assert.equal((await indiqatorAdapter.createLead(app, integration(), payload)).externalLeadId, LEAD_ID);
  status = 'ERROR';
  await assert.rejects(indiqatorAdapter.createLead(app, integration(), payload), { code: 'EXTERNAL_CRM_ERROR' });
});

test('createLead: a 401 drops the token and retries once', async (t) => {
  withCredentials(t);
  let posts = 0;
  const { tokenCalls } = mockHttp(t, {
    token: (n) => ({ status: 200, data: { access_token: `tok-${n}`, expires_in: 3600 } }),
    api: (config) => {
      if (config.method === 'POST' && (posts += 1) === 1) throw httpError(401, {});
      return defaultApi(config);
    },
  });
  const payload = applyIndiqatorPayloadRules(mappedPayload(), leadRow, FIELD_PRESET);
  const result = await indiqatorAdapter.createLead(app, integration(), payload);
  assert.equal(result.externalLeadId, LEAD_ID);
  assert.equal(tokenCalls.length, 2);
});

test('createLead: validation errors are permanent and carry ProblemDetails text only', async (t) => {
  withCredentials(t);
  mockHttp(t, {
    api: (config) => {
      if (config.method === 'POST') throw httpError(400, { title: 'Validation failed', errors: { 'customerInformation.postcode': ['Too long'] } });
      return defaultApi(config);
    },
  });
  const payload = applyIndiqatorPayloadRules(mappedPayload(), leadRow, FIELD_PRESET);
  await assert.rejects(indiqatorAdapter.createLead(app, integration(), payload), (err) => {
    assert.equal(err.code, 'FIELD_MAPPING_INVALID');
    assert.match(err.message, /HTTP 400: Validation failed - customerInformation\.postcode: Too long/);
    assert.doesNotMatch(err.message, /jane@example\.com/);
    return true;
  });
});

test('createLead: unknown department is a configuration error; missing one is too', async (t) => {
  withCredentials(t);
  mockHttp(t, { api: () => { throw httpError(404, { title: 'Not Found' }); } });
  await assert.rejects(indiqatorAdapter.createLead(app, integration(), {}), { code: 'INVALID_CRM_CONFIGURATION' });
  await assert.rejects(indiqatorAdapter.createLead(app, integration({ indiqator_department_id: null }), {}), { code: 'INVALID_CRM_CONFIGURATION' });
});

test('updateLead sends nothing (Indiqator has no update API)', async (t) => {
  const { tokenCalls, apiCalls } = mockHttp(t);
  const result = await indiqatorAdapter.updateLead(app, integration(), LEAD_ID, { comments: 'x' });
  assert.equal(result.skipped, true);
  assert.equal(tokenCalls.length + apiCalls.length, 0);
});

test('testConnection: token plus department read, no lead sent', async (t) => {
  withCredentials(t);
  const { apiCalls } = mockHttp(t);
  const result = await indiqatorAdapter.testConnection(app, integration());
  assert.equal(result.ok, true);
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].method, 'GET');
  assert.ok(!apiCalls.some((c) => c.method === 'POST'));
});

test('testConnection: rejected credentials report not ok; missing ones throw', async (t) => {
  withCredentials(t);
  mockHttp(t, { token: () => { throw httpError(401, {}); } });
  const result = await indiqatorAdapter.testConnection(app, integration());
  assert.equal(result.ok, false);
  assert.equal(result.httpStatus, 401);

  t.mock.restoreAll();
  withCredentials(t, { id: null });
  mockHttp(t);
  await assert.rejects(indiqatorAdapter.testConnection(app, integration()), { code: 'AUTHENTICATION_FAILED' });
});
