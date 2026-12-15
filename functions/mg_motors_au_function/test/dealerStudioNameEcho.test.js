'use strict';

process.env.ZOHO_CLIENT_ID = process.env.ZOHO_CLIENT_ID || 'test-client-id';
process.env.ZOHO_CLIENT_SECRET = process.env.ZOHO_CLIENT_SECRET || 'test-client-secret';
process.env.ZOHO_REFRESH_TOKEN = process.env.ZOHO_REFRESH_TOKEN || 'test-refresh-token';
process.env.ZOHO_API_DOMAIN = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.in';
process.env.ZOHO_ACCOUNTS_DOMAIN = process.env.ZOHO_ACCOUNTS_DOMAIN || 'https://accounts.zoho.in';
process.env.ZOHO_WEBHOOK_TOKEN = process.env.ZOHO_WEBHOOK_TOKEN || 'test-webhook-token';

// MG weekly meeting, 15 Dec 2026: Dealer Studio names grew on every round trip
// ("Lyall Stevens" -> "Lyall Stevens STEVENS" -> "... STEVENS STEVENS"). We sent
// the full name as first_name with no last_name; Dealer Studio posted back
// first_name + its own last_name, and MG took that as a dealer edit.

const test = require('node:test');
const assert = require('node:assert/strict');

const crmIntegrationService = require('../services/integrations/crmIntegrationService');
const leadMappingService = require('../services/integrations/leadMappingService');
const oemCrmService = require('../services/zohoCrmService');
const { isRepeatedNameEcho } = require('../services/integrations/customerNameEcho');
const { FIELD_PRESET, INBOUND_STATUS_PRESET } = require('../services/integrations/adapters/dealerStudioMappings');
const { setupOutbound } = require('./helpers/outboundHarness');

const MAPPINGS = FIELD_PRESET.map(({ note, ...row }) => ({ integration_id: '1000', ...row }));

const SALES_LEAD = {
  crm_record_id: 'ZL1', enquiry_id: 'ENQ-1', customer_name: 'Lyall Stevens',
  mobile_number: '0412345678', email_address: 'lyall@example.com', postcode: '2750', dealer_code: 'AU999',
  nature_of_enquiry: 'Test Drive', lead_department: 'Sales', accept_privacy_policy: true,
  enquiry_model: 'MG ZS', lead_status: 'Not Contacted', lead_source: 'Website',
};

const build = (lead, crmType = 'DEALER_STUDIO') =>
  crmIntegrationService._test.buildOutboundPayload({ ...SALES_LEAD, ...lead }, MAPPINGS, [], { crmType, operation: 'UPDATE_LEAD' });

// ------------------------------------------------------------------- outbound

test('Dealer Studio gets the name split as MG stores it, not the full name as the first name', () => {
  const payload = build({});
  assert.equal(payload.first_name, 'Lyall');
  assert.equal(payload.last_name, 'Stevens');
});

test('a multi-word surname stays together in the last name', () => {
  const payload = build({ customer_name: 'Jacques Du Casse' });
  assert.equal(payload.first_name, 'Jacques');
  assert.equal(payload.last_name, 'Du Casse');
});

test('a single-word name still goes out as the first name, with no last name to clear', () => {
  const payload = build({ customer_name: 'Moses' });
  assert.equal(payload.first_name, 'Moses');
  assert.equal(payload.last_name, undefined);
});

test('stored name parts still win over the split', () => {
  const payload = build({ first_name: 'Mary Ann', last_name: 'Smith', customer_name: 'Mary Ann Smith' });
  assert.equal(payload.first_name, 'Mary Ann');
  assert.equal(payload.last_name, 'Smith');
});

for (const crmType of ['FUSION_SD', 'AUTOPLAY', 'ZOHO_CRM', 'GENERIC_REST', 'SOME_FUTURE_CRM', undefined]) {
  test(`every CRM gets the split name too (${crmType || 'no type'})`, () => {
    const fields = leadMappingService.deriveSourceFields({ customer_name: 'Lyall Stevens' });
    assert.equal(fields.first_name, 'Lyall');
    assert.equal(fields.last_name, 'Stevens');
    const payload = build({ lead_status: '' }, crmType);
    assert.equal(payload.first_name, 'Lyall', crmType);
    assert.equal(payload.last_name, 'Stevens', crmType);
  });
}

// -------------------------------------------------------------------- inbound

test('isRepeatedNameEcho: MG\'s name plus words it already has is an echo; a new word is an edit', () => {
  assert.equal(isRepeatedNameEcho('Lyall Stevens STEVENS', 'Lyall Stevens'), true);
  assert.equal(isRepeatedNameEcho('Lyall Stevens STEVENS STEVENS', 'Lyall Stevens'), true);
  assert.equal(isRepeatedNameEcho('Kumar Aklesh Kumar Aklesh', 'Kumar Aklesh'), true);
  assert.equal(isRepeatedNameEcho('Emran Khaleque khaleque', 'Emran Khaleque'), true);
  assert.equal(isRepeatedNameEcho('Lyall Stevens Smith', 'Lyall Stevens'), false, 'a new surname is a real edit');
  assert.equal(isRepeatedNameEcho('Jon Smith', 'Jon'), false, 'adding a surname is a real edit');
  assert.equal(isRepeatedNameEcho('Lyall Stevenson', 'Lyall Stevens'), false);
  assert.equal(isRepeatedNameEcho('Lyall Stevens', ''), false);
});

const DS_LEAD_ID = '100001';

function harnessFor(t, lead = {}) {
  const harness = setupOutbound(t, {
    integration: { crm_type: 'DEALER_STUDIO', base_url: 'https://8.8.8.8', create_lead_endpoint: '/api/v1/leads', inbound_enabled: true, webhook_enabled: true },
    mapping: { external_crm_lead_id: DS_LEAD_ID },
    lead: { lead_status: 'Contacted', customer_name: 'Lyall Stevens', ...lead },
  });
  harness.db.tables.integration_field_mappings.splice(0, Infinity, ...MAPPINGS);
  harness.db.tables.integration_status_mappings.splice(0, Infinity, ...INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({
    integration_id: '1000', source_status: dealer_status, target_status: mg_status, direction: 'EXTERNAL_TO_ZOHO',
  })));
  harness.db.tables.notifications = [];
  return harness;
}

const receive = (harness, contact) => crmIntegrationService.processInboundWebhook(
  harness.db.app, harness.integration, { id: 200001, leads: [{ id: DS_LEAD_ID }], contact }, oemCrmService
);

test('the echo that used to grow the name ("Lyall Stevens" + "STEVENS") no longer writes to MG', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { first_name: 'Lyall Stevens', last_name: 'STEVENS' });
  assert.deepEqual(harness.oemWrites, [], 'nothing written to MG');
  assert.equal(harness.db.tables.leads[0].customer_name, 'Lyall Stevens');
});

test('the parts we now send, posted back, are no change', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { first_name: 'Lyall', last_name: 'STEVENS' });
  assert.deepEqual(harness.oemWrites, []);
});

test('a lead already corrupted stops growing (it is not repaired: existing leads are left as they are)', async (t) => {
  const harness = harnessFor(t, { customer_name: 'Lyall Stevens STEVENS STEVENS' });
  await receive(harness, { first_name: 'Lyall Stevens STEVENS STEVENS', last_name: 'STEVENS' });
  assert.deepEqual(harness.oemWrites, []);
  assert.equal(harness.db.tables.leads[0].customer_name, 'Lyall Stevens STEVENS STEVENS');
});

test('a real name change by the dealer still reaches MG', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { first_name: 'Lyall', last_name: 'Stevenson' });
  assert.equal(harness.oemWrites.length, 1);
  assert.deepEqual(harness.oemWrites[0].fields, { First_Name: 'Lyall', Last_Name: 'Stevenson' });
});

// ------------------------------------------------- the inbound guard, any CRM

const fixtures = require('./helpers/fusionFixtures');
const { FIELD_PRESET: FUSION_FIELDS, STATUS_PRESET: FUSION_STATUSES } = require('./helpers/fusionPresets');

function fusionHarness(t) {
  const before = process.env.FUSION_INBOUND_V2;
  process.env.FUSION_INBOUND_V2 = 'true';
  t.after(() => { if (before === undefined) delete process.env.FUSION_INBOUND_V2; else process.env.FUSION_INBOUND_V2 = before; });
  const harness = setupOutbound(t, { lead: { lead_status: 'Contacted' } }); // customer_name 'Jane Citizen'
  harness.db.tables.integration_field_mappings.splice(0, Infinity, ...FUSION_FIELDS);
  harness.db.tables.integration_status_mappings.splice(0, Infinity, ...FUSION_STATUSES);
  harness.db.tables.notifications = [];
  return harness;
}

const fusionPost = (harness, extra) => crmIntegrationService.processInboundWebhook(
  harness.db.app, harness.integration, { leadId: fixtures.FUSION_TEST_LEAD_ID, ...extra }, oemCrmService
);

test('Fusion: a name echoed back with the surname again is not written to MG', async (t) => {
  const harness = fusionHarness(t);
  const result = await fusionPost(harness, { contact: { firstName: 'Jane Citizen', lastName: 'CITIZEN' } });
  assert.equal(result.skipped, true, JSON.stringify(result));
  assert.deepEqual(harness.oemWrites, []);
  assert.equal(harness.db.tables.leads[0].customer_name, 'Jane Citizen');
  assert.equal(harness.alerts.mock.callCount(), 0, 'no false alert');
});
