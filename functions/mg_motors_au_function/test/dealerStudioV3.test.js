'use strict';

process.env.ZOHO_CLIENT_ID = process.env.ZOHO_CLIENT_ID || 'test-client-id';
process.env.ZOHO_CLIENT_SECRET = process.env.ZOHO_CLIENT_SECRET || 'test-client-secret';
process.env.ZOHO_REFRESH_TOKEN = process.env.ZOHO_REFRESH_TOKEN || 'test-refresh-token';
process.env.ZOHO_API_DOMAIN = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.in';
process.env.ZOHO_ACCOUNTS_DOMAIN = process.env.ZOHO_ACCOUNTS_DOMAIN || 'https://accounts.zoho.in';
process.env.ZOHO_WEBHOOK_TOKEN = process.env.ZOHO_WEBHOOK_TOKEN || 'test-webhook-token';

// Dealer Studio API mapping update (2 Nov 2026): outbound payload (category,
// provider, consent, transcript, nested targets) and webhook schema v3
// (appointments, test_drives, lost reason, provider).

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

const crmIntegrationService = require('../services/integrations/crmIntegrationService');
const leadMappingService = require('../services/integrations/leadMappingService');
const dealerStudioAdapter = require('../services/integrations/adapters/dealerStudioAdapter');
const integrationAuthService = require('../services/integrations/integrationAuthService');
const oemCrmService = require('../services/zohoCrmService');
const logger = require('../utils/logger');
const { nestDottedKeys } = require('../services/integrations/adapters/nestDottedKeys');
const {
  resolveCategory, formatChatTranscript, applyDealerStudioPayloadRules, PROVIDER_NAME, SOURCE_NAME,
} = require('../services/integrations/adapters/dealerStudioPayload');
const {
  translateDealerStudioWebhook, mayApplyTestDriveOutcome,
} = require('../services/integrations/adapters/dealerStudioInbound');
const { FIELD_PRESET, INBOUND_STATUS_PRESET } = require('../services/integrations/adapters/dealerStudioMappings');
const { setupOutbound, LEAD } = require('./helpers/outboundHarness');

// ------------------------------------------------------------------ fixtures

const MAPPINGS = FIELD_PRESET.map(({ note, ...row }) => ({ integration_id: '1000', ...row }));

const SALES_LEAD = {
  crm_record_id: 'ZL1', enquiry_id: 'ENQ-1', first_name: 'Jane', last_name: 'Citizen', customer_name: 'Jane Citizen',
  mobile_number: '0412345678', email_address: 'jane@example.com', postcode: '3000', dealer_code: 'AU999',
  customer_message: 'Can I book a drive?', nature_of_enquiry: 'Test Drive', lead_department: 'Sales',
  accept_privacy_policy: true, receive_marketing_updates: true, enquiry_model: 'MG ZS', enquiry_variant: 'Essence',
  enquiry_powertrain: 'Hybrid', lead_status: 'Not Contacted', lead_source: 'Website',
  chat_transcript: 'Bot: Hello\nCustomer: I want a test drive',
};

const build = (lead = {}, { operation = 'CREATE_LEAD', mappings = MAPPINGS } = {}) =>
  crmIntegrationService._test.buildOutboundPayload({ ...SALES_LEAD, ...lead }, mappings, [], { crmType: 'DEALER_STUDIO', operation });

// -------------------------------------------------- 1. department -> category

test('category: every department and nature maps to the exact, case-sensitive Dealer Studio value', () => {
  const cases = [
    ['Sales', 'Test Drive', 'Test Drive Booking'],
    ['Sales', 'Product Enquiry', 'New Vehicle Enquiry'],
    ['Sales', 'Finance Enquiry', 'Finance Enquiry'],
    ['Service', '', 'Service Enquiry'],
    ['Parts', undefined, 'Parts Enquiry'],
    ['Customer Care', 'Test Drive', 'General Enquiry'],
    ['Marketing', null, 'General Enquiry'],
    ['Aftersales', '', 'General Enquiry'],
    ['General', '', 'General Enquiry'],
  ];
  cases.forEach(([department, nature, expected]) => {
    assert.equal(resolveCategory(department, nature), expected, `${department} + ${nature}`);
  });
});

test('category: input is matched ignoring case and spacing, but the output is always the exact value', () => {
  assert.equal(resolveCategory('  SALES ', 'test  drive'), 'Test Drive Booking');
  assert.equal(resolveCategory('service', ''), 'Service Enquiry');
});

test('category: an unknown department, a missing department or an unknown Sales nature is FIELD_MAPPING_INVALID', () => {
  for (const [department, nature] of [['Finance', ''], ['', 'Test Drive'], [undefined, undefined], ['Sales', 'Fleet'], ['Sales', '']]) {
    assert.throws(() => resolveCategory(department, nature), (err) => err.code === 'FIELD_MAPPING_INVALID', `${department}/${nature}`);
  }
});

test('category is sent in place of the raw Nature of Enquiry, and the department is kept in fields.lead_department', () => {
  const body = nestDottedKeys(build({ lead_department: 'Service', nature_of_enquiry: 'Test Drive' }));
  assert.equal(body.category, 'Service Enquiry');
  assert.equal(body.fields.lead_department, 'Service');
});

// ------------------------------------------- 2. required / optional fields

test('a full lead builds the confirmed Dealer Studio body, with nested targets', () => {
  const body = nestDottedKeys(build());
  assert.deepEqual(body, {
    first_name: 'Jane',
    last_name: 'Citizen',
    email: 'jane@example.com',
    mobile: '0412345678',
    phone: '0412345678', // Dealer Studio requires phone; copied from the mapped mobile
    message: 'Can I book a drive?',
    category: 'Test Drive Booking',
    address_attributes: { postcode: '3000' },
    opt_in: true,
    fields: {
      privacy_policy_accepted: true,
      lead_department: 'Sales',
      model: 'MG ZS',
      vehicle_badge: 'Essence',
      powertrain: 'Hybrid',
    },
    chat_transcript: [{ message: 'Hello', type: 'bot' }, { message: 'I want a test drive', type: 'user' }],
    provider_id: 'ENQ-1',
    dealer_code: 'AU999',
    provider: 'MG Leads Exchange',
    source: 'Manufacturer',
  });
});

test('lead_state and subsource are never sent, even when a mapping or the lead carries them', () => {
  const mappings = [...MAPPINGS, { source_field: 'lead_origin', target_field: 'subsource', data_type: 'string', required: false },
    { source_field: 'lead_source', target_field: 'lead_state', data_type: 'string', required: false }];
  for (const operation of ['CREATE_LEAD', 'UPDATE_LEAD']) {
    const payload = build({}, { operation, mappings });
    assert.equal(Object.hasOwn(payload, 'lead_state'), false);
    assert.equal(Object.hasOwn(payload, 'subsource'), false);
    assert.equal(Object.hasOwn(payload, 'status'), false, 'the status is dealer-managed');
  }
});

test('missing optional fields are left out, not sent empty', () => {
  const payload = build({
    customer_message: '', enquiry_model: '', enquiry_variant: undefined, enquiry_powertrain: null, chat_transcript: '', last_name: undefined,
  });
  ['message', 'fields.model', 'fields.vehicle_badge', 'fields.powertrain', 'chat_transcript', 'last_name'].forEach((key) => {
    assert.equal(Object.hasOwn(payload, key), false, key);
  });
  assert.equal(payload.email, 'jane@example.com');
  assert.equal(payload.category, 'Test Drive Booking');
});

test('Make and Chat URL have no MG source yet: they are omitted rather than invented', () => {
  const payload = build();
  assert.equal(Object.hasOwn(payload, 'fields.make'), false);
  assert.equal(Object.hasOwn(payload, 'fields.chat_url'), false);
  const withValues = build({ vehicle_make: 'MG', chat_url: 'https://chat.example.com/c/1' });
  assert.equal(withValues['fields.make'], 'MG');
  assert.equal(withValues['fields.chat_url'], 'https://chat.example.com/c/1');
});

test('a missing required value still fails the existing validation', () => {
  assert.throws(() => build({ email_address: '' }), (err) => err.code === 'FIELD_MAPPING_INVALID');
  assert.throws(() => build({ postcode: '' }), (err) => err.code === 'FIELD_MAPPING_INVALID');
});

test('the default map satisfies the mandatory-mapping check for Dealer Studio only', () => {
  const sources = FIELD_PRESET.map((row) => row.source_field);
  assert.deepEqual(leadMappingService.missingDeliveryMappingFields(sources, 'DEALER_STUDIO'), []);
  assert.ok(leadMappingService.missingDeliveryMappingFields(sources, 'GENERIC_REST').length > 0);
  assert.ok(leadMappingService.missingDeliveryMappingFields(sources, 'FUSION_SD').length > 0);
});

test('no two default mappings share a target (the save route refuses duplicates) and none is unsafe', () => {
  const targets = FIELD_PRESET.map((row) => row.target_field.toLowerCase());
  assert.equal(new Set(targets).size, targets.length);
  assert.equal(leadMappingService.findTargetFieldProblem(FIELD_PRESET.map((row) => row.target_field), { nested: true }), null);
});

// ------------------------------------------------------- 3. consent booleans

test('marketing opt-in and privacy acceptance go out as real booleans', () => {
  for (const [input, expected] of [[true, true], [false, false], ['true', true], ['false', false], ['Yes', true], ['0', false]]) {
    const body = nestDottedKeys(build({ receive_marketing_updates: input, accept_privacy_policy: input }));
    assert.strictEqual(body.opt_in, expected, `opt_in ${input}`);
    assert.strictEqual(body.fields.privacy_policy_accepted, expected, `privacy ${input}`);
  }
});

test('an unreadable consent value is left out, never guessed as false', () => {
  const payload = build({ receive_marketing_updates: 'maybe', accept_privacy_policy: 'unknown' });
  assert.equal(Object.hasOwn(payload, 'opt_in'), false);
  assert.equal(Object.hasOwn(payload, 'fields.privacy_policy_accepted'), false);
});

// -------------------------------------------------- 4. provider / provider id

test('provider and source are fixed, and the MG Enquiry ID is sent as provider_id', () => {
  const payload = build({ provider: 'someone else', source: 'Website' });
  assert.equal(payload.provider, PROVIDER_NAME);
  assert.equal(payload.provider, 'MG Leads Exchange');
  assert.equal(payload.source, SOURCE_NAME);
  assert.equal(payload.source, 'Manufacturer');
  assert.equal(payload.provider_id, 'ENQ-1');
});

test('provider_id falls back to the CRM record id when the enquiry id is missing, and is always a string', () => {
  assert.equal(build({ enquiry_id: '', crm_record_id: '99' }).provider_id, '99');
  assert.equal(build({ enquiry_id: 12345 }).provider_id, '12345');
});

// ------------------------------------------------------ 5. chat transcript

test('chat transcript: speaker lines become { message, type } entries', () => {
  assert.deepEqual(formatChatTranscript('Bot: Hi, how can I help?\nCustomer: A test drive\nplease\nBot: Sure'), [
    { message: 'Hi, how can I help?', type: 'bot' },
    { message: 'A test drive\nplease', type: 'user' },
    { message: 'Sure', type: 'bot' },
  ]);
  assert.deepEqual(formatChatTranscript('User: hello\r\nAssistant: hi'), [
    { message: 'hello', type: 'user' }, { message: 'hi', type: 'bot' },
  ]);
});

test('chat transcript: an array or a JSON array is normalised, unknown speakers dropped', () => {
  const entries = [{ text: 'a', role: 'bot' }, { message: 'b', type: 'USER' }, { message: 'c', type: 'agent' }, null, 'x', { type: 'bot' }];
  const expected = [{ message: 'a', type: 'bot' }, { message: 'b', type: 'user' }];
  assert.deepEqual(formatChatTranscript(entries), expected);
  assert.deepEqual(formatChatTranscript(JSON.stringify(entries)), expected);
});

test('chat transcript: text with no recognised speaker, blanks and junk give nothing (never guessed)', () => {
  for (const raw of ['just some words', '', '   ', null, undefined, 42, {}, '[not json', 'Manager: hello']) {
    assert.deepEqual(formatChatTranscript(raw), [], String(raw));
  }
});

test('chat transcript: a very long chat keeps the latest entries and stays within the size budget', () => {
  const raw = Array.from({ length: 400 }, (_, i) => `${i % 2 ? 'Bot' : 'Customer'}: ${'x'.repeat(200)} ${i}`).join('\n');
  const entries = formatChatTranscript(raw);
  assert.ok(entries.length > 0 && entries.length <= 200);
  assert.ok(Buffer.byteLength(JSON.stringify(entries)) <= 20000);
  assert.ok(entries[entries.length - 1].message.endsWith('399'));
});

// ---------------------------------------------------------- the adapter body

test('createLead sends the nested lead body to /api/v1/leads', async (t) => {
  t.mock.method(integrationAuthService, 'getDecryptedCredential', async () => 'ds-key');
  const calls = [];
  t.mock.method(axios, 'request', async (config) => {
    calls.push(config);
    return { status: 201, data: { id: 100001, lead_cluster_id: 200001 }, headers: {} };
  });
  const integration = { ROWID: '2001', dealer_code: 'AU999', crm_type: 'DEALER_STUDIO', base_url: 'https://8.8.8.8', create_lead_endpoint: '/api/v1/leads' };

  const result = await dealerStudioAdapter.createLead({}, integration, build());

  const sent = JSON.parse(calls[0].data);
  assert.equal(sent.lead.address_attributes.postcode, '3000');
  assert.equal(sent.lead.fields.vehicle_badge, 'Essence');
  assert.equal(sent.lead.category, 'Test Drive Booking');
  assert.equal(Object.hasOwn(sent.lead, 'lead_state'), false);
  assert.equal(Object.hasOwn(sent.lead, 'subsource'), false);
  assert.equal(result.externalLeadId, '100001');
});

test('rules do not modify the payload they are given', () => {
  const flat = { category: 'Test Drive', 'fields.lead_department': 'Sales' };
  const frozen = Object.freeze({ ...flat });
  const out = applyDealerStudioPayloadRules(frozen, SALES_LEAD, MAPPINGS);
  assert.deepEqual(frozen, flat);
  assert.notEqual(out, frozen);
});

// ------------------------------------- 6. webhook v3: translator

const V3 = {
  id: 200001,
  status: 'Test Drive Booked',
  status_type: 'Working',
  updated_at: '2026-11-02T01:00:00Z',
  leads: [{ id: 100001 }],
  provider: { name: 'MG Leads Exchange', provider_id: 'ENQ-1' },
  appointments: [{ purpose: 'Test Drive', status: 'Booked', starts_at: '2026-11-05T23:00:00Z' }],
  test_drives: [{ status: 'Completed', checked_out_at: '2026-11-05T23:05:00Z', checked_in_at: '2026-11-05T23:35:00Z' }],
};

test('v3: appointments, test drives, status type and provider are all read', () => {
  const out = translateDealerStudioWebhook(V3, [{ source_field: 'lead_status', target_field: 'status' }]);
  assert.deepEqual(out.appointments, [{ purpose: 'Test Drive', status: 'Booked', startsAt: '2026-11-05T23:00:00Z' }]);
  assert.deepEqual(out.testDrives, [{ status: 'Completed', checkedOutAt: '2026-11-05T23:05:00Z', checkedInAt: '2026-11-05T23:35:00Z' }]);
  assert.equal(out.statusType, 'working');
  assert.deepEqual(out.provider, { name: 'MG Leads Exchange', providerId: 'ENQ-1' });
  assert.equal(out.outcome, 'Test Drive');
  assert.deepEqual(out.record, { status: 'working', modified_at: '2026-11-02T01:00:00Z', enquiry_outcome: 'Test Drive', __test_drive_at: '2026-11-05T23:35:00Z', __test_drive_completed: true });
});

test('v3: every status type is read case-insensitively', () => {
  ['New', 'Working', 'Lost', 'Invalid'].forEach((type) => {
    assert.equal(translateDealerStudioWebhook({ id: 1, status_type: type }).record.status, type.toLowerCase());
  });
  // Converted and Delivered are an outcome (Retail Order), not a status.
  ['Converted', 'Delivered'].forEach((type) => {
    const out = translateDealerStudioWebhook({ id: 1, status_type: type });
    assert.equal(out.record.status, undefined);
    assert.equal(out.statusType, type.toLowerCase());
  });
});

test('v3: only a Completed test drive is an outcome; booked, in-progress or cancelled ones are not', () => {
  for (const status of ['Booked', 'In Progress', 'Cancelled', 'No Show', '', undefined]) {
    const out = translateDealerStudioWebhook({ id: 1, test_drives: [{ status }] });
    assert.equal(out.outcome, null, String(status));
    assert.equal(out.hasUpdate, false);
  }
  assert.equal(translateDealerStudioWebhook({ id: 1, test_drives: [{ status: 'completed' }] }).outcome, 'Test Drive');
  assert.equal(translateDealerStudioWebhook({ id: 1, test_drives: [{ status: 'Booked' }, { status: 'Completed' }] }).outcome, 'Test Drive');
});

test('v3: the outcome key follows the dealer mapping for enquiry_outcome', () => {
  const out = translateDealerStudioWebhook({ id: 1, test_drives: [{ status: 'Completed' }] }, [{ source_field: 'enquiry_outcome', target_field: 'outcome' }]);
  assert.deepEqual(out.record, { outcome: 'Test Drive', __test_drive_completed: true });
});

test('v3: lost_reason and lost_reason_comment map to the MG reason, with the dealer wording kept', () => {
  const bought = translateDealerStudioWebhook({ id: 1, status_type: 'lost', lost_reason: 'bought_elsewhere', lost_reason_comment: 'Went to a Kia dealer', updated_at: '2026-11-02T01:00:00Z' });
  assert.deepEqual(bought.lost, {
    reason: 'Bought elsewhere', subReason: 'Went to a Kia dealer', at: '2026-11-02T01:00:00Z',
    mgReason: 'Bought Elsewhere', dealerLabel: 'Dealer Studio', verbatim: true,
  });
  const finance = translateDealerStudioWebhook({ id: 1, status_type: 'lost', lost_reason: 'failed_on_finance' });
  assert.equal(finance.lost.mgReason, 'Other');
  assert.equal(finance.lost.reason, "Couldn't get finance");
  const unknown = translateDealerStudioWebhook({ id: 1, status_type: 'lost', lost_reason: 'new_reason_code' });
  assert.equal(unknown.lost.mgReason, 'Other');
  assert.equal(unknown.lost.reason, 'new reason code');
  assert.equal(translateDealerStudioWebhook({ id: 1, status_type: 'lost' }).lost, null);
  assert.equal(translateDealerStudioWebhook({ id: 1, status_type: 'lost', lost_reason_comment: 'x' }).lost.mgReason, 'Other');
});

test('v3: malformed lists and objects are skipped without throwing', () => {
  const bodies = [
    { id: 1, appointments: 'nope', test_drives: 7, provider: 'x', leads: 'y' },
    { id: 1, appointments: [null, 1, 'a', [], {}], test_drives: [null, {}, { status: 5 }], provider: [] },
    { id: 1, provider: {}, lost_reason: { a: 1 }, status_type: { x: 1 } },
    { id: 1, appointments: Array.from({ length: 500 }, () => ({ purpose: 'x' })) },
  ];
  bodies.forEach((body) => {
    const out = translateDealerStudioWebhook(body, []);
    assert.equal(out.outcome, null);
    assert.equal(out.provider, null);
    assert.ok(out.appointments.length <= 50);
  });
  assert.equal(translateDealerStudioWebhook({ id: 1, status_type: { x: 1 } }).hasStatus, false);
});

test('outcome guard: a Completed test drive never replaces an outcome the lead has moved past', () => {
  for (const open of ['', undefined, null, '-None-', 'Outcome Pending', 'No Outcome', 'Test Drive']) {
    assert.equal(mayApplyTestDriveOutcome(open), true, String(open));
  }
  for (const closed of ['Retail Order', 'Purchase', 'Fleet Order', 'On-Sold Demo', 'Lost']) {
    assert.equal(mayApplyTestDriveOutcome(closed), false, closed);
  }
});

// ------------------------------------------- 7/8. webhook v3: end to end

const DS_LEAD_ID = '100001';

function harnessFor(t, { lead = {} } = {}) {
  const harness = setupOutbound(t, {
    integration: { crm_type: 'DEALER_STUDIO', base_url: 'https://8.8.8.8', create_lead_endpoint: '/api/v1/leads', inbound_enabled: true, webhook_enabled: true },
    mapping: { external_crm_lead_id: DS_LEAD_ID },
    lead: { lead_status: 'Not Contacted', ...lead },
  });
  harness.db.tables.integration_field_mappings.splice(0, Infinity, ...MAPPINGS);
  harness.db.tables.integration_status_mappings.splice(0, Infinity, ...INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({
    integration_id: '1000', source_status: dealer_status, target_status: mg_status, direction: 'EXTERNAL_TO_ZOHO',
  })));
  harness.db.tables.notifications = [];
  return harness;
}

const receive = (harness, payload) =>
  crmIntegrationService.processInboundWebhook(harness.db.app, harness.integration, payload, oemCrmService);

test('a Completed test drive sets MG Enquiry Outcome to Test Drive (with the status in the same post)', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, V3);
  assert.equal(result.ok, true);
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Contacted', Enquiry_Outcome: 'Test Drive' } }]);
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Test Drive');
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
});

test('a Completed test drive on its own (no status in the post) sets the outcome and moves a waiting lead to Contacted', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Contacted', Enquiry_Outcome: 'Test Drive' } }]);
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Test Drive');
});

test('a Completed test drive moves a waiting lead to Contacted; a progressed or Lost lead keeps its status (MG, 25 Nov 2026)', async (t) => {
  for (const waiting of ['Not Contacted', 'Update Pending', '']) {
    const harness = harnessFor(t, { lead: { lead_status: waiting } });
    await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
    assert.equal(harness.oemWrites[0].fields.Lead_Status, 'Contacted', `from "${waiting}"`);
    assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted', `from "${waiting}"`);
  }
  for (const progressed of ['Contacted', 'Follow-up 1', 'Lost Lead']) {
    const harness = harnessFor(t, { lead: { lead_status: progressed } });
    await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
    assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Enquiry_Outcome: 'Test Drive' } }], progressed);
    assert.equal(harness.db.tables.leads[0].lead_status, progressed, `${progressed} is kept`);
  }
});

test('a Completed test drive with status type New still lands on Contacted, never Not Contacted', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Not Contacted' } });
  await receive(harness, { id: 200001, status_type: 'new', leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.equal(harness.oemWrites[0].fields.Lead_Status, 'Contacted');
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
});

test('a Completed test drive in a Lost post leaves the lead Lost', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Not Contacted' } });
  await receive(harness, { id: 200001, status_type: 'lost', leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.equal(harness.db.tables.leads[0].lead_status, 'Lost Lead');
});

test('a Completed test drive dates MG Test Drive Date by when it happened, not the webhook day', async (t) => {
  const harness = harnessFor(t);
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  await receive(harness, {
    id: 200001, updated_at: '2026-11-22T00:00:00Z', leads: [{ id: DS_LEAD_ID }],
    // car out 13:00, back 13:45 AEDT on 19 Nov; an older completed drive is ignored
    test_drives: [
      { status: 'Completed', checked_out_at: '2026-11-10T02:00:00Z', checked_in_at: '2026-11-10T02:30:00Z' },
      { status: 'Completed', checked_out_at: '2026-11-19T02:00:00Z', checked_in_at: '2026-11-19T02:45:00Z' },
    ],
  });
  assert.equal(harness.oemWrites.length, 1);
  assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Test Drive');
  assert.equal(harness.oemWrites[0].fields.Test_Drive_Date, '2026-11-19');
});

test('a re-posted Completed test drive moves a lead an earlier post left at Not Contacted', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Not Contacted', enquiry_outcome: 'Test Drive' } });
  await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Contacted' } }]);
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
});

test('the same Completed test drive posted again changes nothing', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted', enquiry_outcome: 'Test Drive' } });
  const result = await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.equal(result.skipped, true);
  assert.deepEqual(harness.oemWrites, []);
});

test('a re-posted Completed test drive does not move a Retail Order back to Test Drive', async (t) => {
  const harness = harnessFor(t, { lead: { enquiry_outcome: 'Retail Order' } });
  const result = await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.deepEqual(result, { skipped: true, reason: 'OUTCOME_NOT_MOVED_BACKWARDS' });
  assert.deepEqual(harness.oemWrites, []);
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Retail Order');
});

// Test Drive Date on sales (30 Nov 2026): a sale post that also carries the Completed
// test drive used to drop it, leaving Retail Order with no Test Drive Date.
const DRIVE_19_NOV = { status: 'Completed', checked_out_at: '2026-11-19T02:00:00Z', checked_in_at: '2026-11-19T02:45:00Z' };
const timelineChanges = (harness) => harness.logs()
  .filter((l) => l.status === 'SUCCESS' && l.field_changes)
  .flatMap((l) => JSON.parse(l.field_changes));

test('a sale post with a Completed test drive sets Retail Order AND dates the Test Drive Date', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted' } });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  await receive(harness, { id: 200001, status_type: 'converted', updated_at: '2026-11-25T05:45:00Z', leads: [{ id: DS_LEAD_ID }], test_drives: [DRIVE_19_NOV] });
  assert.equal(harness.oemWrites.length, 1);
  assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Purchase', 'the sale stays the outcome');
  assert.equal(harness.oemWrites[0].fields.Test_Drive_Date, '2026-11-19', 'dated by the drive, not the sale');
  assert.ok(timelineChanges(harness).some((c) => c.field === 'test_drive_date' && c.to === '2026-11-19'), 'shown on the timeline');
});

test('a sale post with a Completed test drive keeps a Test Drive Date MG already has', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted' } });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{ Test_Drive_Date: '2026-11-12' }]);
  await receive(harness, { id: 200001, status_type: 'converted', leads: [{ id: DS_LEAD_ID }], test_drives: [DRIVE_19_NOV] });
  assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Purchase');
  assert.equal(harness.oemWrites[0].fields.Test_Drive_Date, undefined);
});

test('a sale post without a Completed test drive sets no Test Drive Date', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted' } });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  await receive(harness, {
    id: 200001, status_type: 'converted', leads: [{ id: DS_LEAD_ID }],
    test_drives: [{ status: 'Ready' }], appointments: [{ purpose: 'Test Drive', status: 'pending', starts_at: '2026-11-19T02:00:00Z' }],
  });
  assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Purchase');
  assert.equal(harness.oemWrites[0].fields.Test_Drive_Date, undefined);
});

test('a re-posted Completed test drive fills a missing Test Drive Date on an order, without moving the outcome', async (t) => {
  // One mock for the whole test: re-mocking in the loop would leak past it.
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  for (const outcome of ['Retail Order', 'Purchase', 'Lost']) {
    const harness = harnessFor(t, { lead: { lead_status: 'Contacted', enquiry_outcome: outcome } });
    const result = await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [DRIVE_19_NOV] });
    assert.deepEqual(result, { ok: true, reason: 'TEST_DRIVE_DATE_UPDATED', zohoLeadId: 'ZL1' }, outcome);
    // MG holds no First Action Date: the test drive is the first action (15 Dec 2026).
    assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Test_Drive_Date: '2026-11-19', First_Action_Date: '2026-11-19' } }], outcome);
    assert.equal(harness.db.tables.leads[0].enquiry_outcome, outcome, `${outcome} is kept`);
    assert.ok(timelineChanges(harness).some((c) => c.field === 'test_drive_date'), outcome);
    assert.ok(timelineChanges(harness).some((c) => c.field === 'first_action_date'), outcome);
  }
});

test('a re-posted Completed test drive moves a later First Action Date back to the drive', async (t) => {
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{ First_Action_Date: '2026-11-25' }]);
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted', enquiry_outcome: 'Retail Order' } });
  await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [DRIVE_19_NOV] });
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Test_Drive_Date: '2026-11-19', First_Action_Date: '2026-11-19' } }]);
  const change = timelineChanges(harness).find((c) => c.field === 'first_action_date');
  assert.equal(change.from, '2026-11-25');
  assert.equal(change.to, '2026-11-19');
});

test('a re-posted Completed test drive writes nothing when MG already has the date', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted', enquiry_outcome: 'Retail Order' } });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{ Test_Drive_Date: '2026-11-19' }]);
  const result = await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [DRIVE_19_NOV] });
  assert.deepEqual(result, { skipped: true, reason: 'OUTCOME_NOT_MOVED_BACKWARDS' });
  assert.deepEqual(harness.oemWrites, []);
});

test('the webhook log names each test drive and appointment with its status and times (no customer data)', async (t) => {
  const harness = harnessFor(t);
  const lines = [];
  t.mock.method(logger, 'info', (source, message) => { lines.push(String(message)); });
  await receive(harness, {
    id: 200001, status_type: 'working', leads: [{ id: DS_LEAD_ID }], first_name: 'Jane', email: 'jane@example.com',
    test_drives: [DRIVE_19_NOV, { status: 'Ready' }],
    appointments: [{ purpose: 'Test Drive', status: 'pending', starts_at: '2026-11-20T03:00:00Z' }],
  });
  const line = lines.find((l) => l.startsWith('Dealer Studio webhook for cluster'));
  assert.equal(line,
    `Dealer Studio webhook for cluster 200001 (dealer AU999, leads ${DS_LEAD_ID}, status_type working): `
    + '1 appointment(s) [Test Drive/pending at=2026-11-20T03:00:00Z], '
    + '2 test drive(s) [Completed out=2026-11-19T02:00:00Z in=2026-11-19T02:45:00Z; Ready out=- in=-]');
  assert.ok(!/jane/i.test(line), 'no customer data');
});

test('booked appointments and in-progress test drives are acknowledged and change nothing', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, {
    id: 200001, leads: [{ id: DS_LEAD_ID }],
    appointments: [{ purpose: 'Test Drive', status: 'Booked', starts_at: '2026-11-05T23:00:00Z' }],
    test_drives: [{ status: 'In Progress', checked_out_at: '2026-11-05T23:05:00Z' }],
  });
  assert.deepEqual(result, { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' });
  assert.deepEqual(harness.oemWrites, []);
});

test('status mapping: new, working, lost and invalid reach MG; converted and delivered set the Retail Order outcome', async (t) => {
  const expectations = { new: 'Not Contacted', working: 'Contacted', lost: 'Lost Lead', invalid: 'Not Qualified' };
  for (const [type, mg] of Object.entries(expectations)) {
    const harness = harnessFor(t, { lead: { lead_status: type === 'new' ? 'Contacted' : 'Not Contacted' } });
    await receive(harness, { id: 200001, status_type: type, leads: [{ id: DS_LEAD_ID }] });
    assert.equal(harness.db.tables.leads[0].lead_status, mg, type);
  }
  // converted and delivered set Enquiry Outcome = Retail Order (stored as
  // "Purchase"). A lead MG still has waiting (Not Contacted) also becomes
  // Contacted, as Fusion Won does (24 Nov 2026).
  for (const type of ['converted', 'delivered']) {
    const harness = harnessFor(t);
    const result = await receive(harness, { id: 200001, status_type: type, leads: [{ id: DS_LEAD_ID }] });
    assert.equal(result.held, undefined, type);
    assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Contacted', Enquiry_Outcome: 'Purchase' } }], type);
    assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Purchase', type);
    assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted', type);
  }
});

test('a sale (converted / delivered) moves a waiting lead to Contacted; a progressed or Lost lead keeps its status', async (t) => {
  for (const waiting of ['Not Contacted', 'Update Pending', '']) {
    const harness = harnessFor(t, { lead: { lead_status: waiting } });
    await receive(harness, { id: 200001, status_type: 'delivered', leads: [{ id: DS_LEAD_ID }] });
    assert.equal(harness.oemWrites[0].fields.Lead_Status, 'Contacted', `from "${waiting}"`);
    assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted', `from "${waiting}"`);
  }
  for (const progressed of ['Contacted', 'Follow-up 1', 'Lost Lead']) {
    const harness = harnessFor(t, { lead: { lead_status: progressed } });
    await receive(harness, { id: 200001, status_type: 'converted', leads: [{ id: DS_LEAD_ID }] });
    assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Enquiry_Outcome: 'Purchase' } }], progressed);
    assert.equal(harness.db.tables.leads[0].lead_status, progressed, `${progressed} is kept`);
  }
});

test('a repeated sale post moves a lead an earlier sale left waiting (the outcome is already Retail Order)', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Not Contacted', enquiry_outcome: 'Purchase' } });
  await receive(harness, { id: 200001, status_type: 'delivered', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(harness.oemWrites.length, 1);
  assert.equal(harness.oemWrites[0].fields.Lead_Status, 'Contacted');
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Purchase');
});

test('a closed Service / Customer Care enquiry is Actioned, never Retail Order, and moves to Contacted (MG, 24 Nov 2026)', async (t) => {
  for (const department of ['Service', 'Customer Care', ' service ']) {
    for (const type of ['converted', 'delivered']) {
      const harness = harnessFor(t, { lead: { lead_department: department, nature_of_enquiry: 'Service Booking' } });
      await receive(harness, { id: 200001, status_type: type, leads: [{ id: DS_LEAD_ID }] });
      assert.deepEqual(harness.oemWrites[0].fields, { Lead_Status: 'Contacted', Enquiry_Outcome: 'Outcome Not Required' }, `${department} ${type}`);
      assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Outcome Not Required');
      assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
    }
  }
});

test('a closed Sales, General or Parts enquiry stays Retail Order (General / Parts until MG decides)', async (t) => {
  for (const department of ['Sales', 'General', 'Parts', '']) {
    const harness = harnessFor(t, { lead: { lead_department: department } });
    await receive(harness, { id: 200001, status_type: 'converted', leads: [{ id: DS_LEAD_ID }] });
    assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Purchase', department || '(blank)');
    assert.equal(harness.oemWrites[0].fields.Lead_Status, 'Contacted', department || '(blank)');
  }
});

test('a re-posted sale on a Service lead MG already holds as Actioned / Contacted changes nothing', async (t) => {
  for (const held of ['Outcome Not Required', 'Actioned']) {
    const harness = harnessFor(t, { lead: { lead_department: 'Service', lead_status: 'Contacted', enquiry_outcome: held } });
    const result = await receive(harness, { id: 200001, status_type: 'delivered', leads: [{ id: DS_LEAD_ID }] });
    assert.deepEqual(harness.oemWrites, [], held);
    assert.equal(result.skipped, true, held);
  }
});

test('a re-posted sale corrects a Service lead an earlier post recorded as Retail Order', async (t) => {
  const harness = harnessFor(t, { lead: { lead_department: 'Service', lead_status: 'Contacted', enquiry_outcome: 'Retail Order' } });
  await receive(harness, { id: 200001, status_type: 'converted', leads: [{ id: DS_LEAD_ID }] });
  assert.deepEqual(harness.oemWrites[0].fields, { Enquiry_Outcome: 'Outcome Not Required' });
});

test('a post with no sale and no completed test drive never moves a waiting lead to Contacted', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Not Contacted' } });
  await receive(harness, { id: 200001, leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'In Progress' }] });
  assert.equal(Object.hasOwn(harness.oemWrites[0]?.fields || {}, 'Lead_Status'), false);
  assert.equal(harness.db.tables.leads[0].lead_status, 'Not Contacted');
});

test('a Lost post writes the mapped Reason_for_Lost, Dealer Studio wording and the lost date', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, status_type: 'lost', lost_reason: 'bought_elsewhere', lost_reason_comment: 'Went to a Kia dealer - cheaper', updated_at: '2026-11-02T01:00:00Z', leads: [{ id: DS_LEAD_ID }] });
  const [write] = harness.oemWrites;
  assert.equal(write.fields.Lead_Status, 'Lost Lead');
  assert.equal(write.fields.Reason_for_Lost, 'Bought Elsewhere');
  assert.equal(write.fields.Reason_For_Loss_Other, 'Dealer (Dealer Studio): Bought elsewhere / Went to a Kia dealer - cheaper');
  assert.equal(write.fields.Lost_Date, '2026-11-02');
});

test('a Lost post also sets MG Enquiry Outcome to Lost, as for Fusion', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, status_type: 'lost', leads: [{ id: DS_LEAD_ID }] });
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Lost Lead', Enquiry_Outcome: 'Lost' } }]);
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Lost');
});

test('a Lost post with a Completed test drive in the cluster sets the outcome to Lost, not Test Drive', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, status_type: 'lost', test_drives: [{ status: 'Completed' }], leads: [{ id: DS_LEAD_ID }] });
  assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Lost');
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Lost');
});

test('a Lost post never replaces an order outcome, and a repeat Lost writes no outcome again', async (t) => {
  for (const outcome of ['Purchase', 'Fleet Order', 'On-Sold Demo']) {
    const harness = harnessFor(t, { lead: { enquiry_outcome: outcome } });
    await receive(harness, { id: 200001, status_type: 'lost', leads: [{ id: DS_LEAD_ID }] });
    assert.equal(Object.hasOwn(harness.oemWrites[0]?.fields || {}, 'Enquiry_Outcome'), false, outcome);
    assert.equal(harness.db.tables.leads[0].enquiry_outcome, outcome, outcome);
  }
  const repeat = harnessFor(t, { lead: { lead_status: 'Lost Lead', enquiry_outcome: 'Lost' } });
  await receive(repeat, { id: 200001, status_type: 'lost', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(repeat.oemWrites.some((w) => Object.hasOwn(w.fields, 'Enquiry_Outcome')), false);
});

test('an unlisted lost reason is recorded as Other with the dealer wording', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, status_type: 'lost', lost_reason: 'too_expensive', leads: [{ id: DS_LEAD_ID }] });
  const [write] = harness.oemWrites;
  assert.equal(write.fields.Reason_for_Lost, 'Other');
  assert.equal(write.fields.Reason_For_Loss_Other, 'Dealer (Dealer Studio): Car too expensive');
});

test('a lost reason on a post that is not Lost is not applied', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, status_type: 'working', lost_reason: 'bought_elsewhere', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(Object.hasOwn(harness.oemWrites[0].fields, 'Reason_for_Lost'), false);
});

// ---------------------------------------------------- 4. provider reconciliation

test('provider reconciliation: unknown lead ids are matched through provider_id (the MG Enquiry ID)', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 424242, status_type: 'working', leads: [{ id: 888888 }], provider: { name: 'MG Leads Exchange', provider_id: 'ENQ-1' } });
  assert.deepEqual(harness.oemWrites.map((w) => w.zohoLeadId), ['ZL1']);
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
});

test('provider reconciliation: another provider, or an unknown enquiry id, is not matched', async (t) => {
  for (const provider of [{ name: 'Some Other Provider', provider_id: 'ENQ-1' }, { name: 'MG Leads Exchange', provider_id: 'ENQ-404' }]) {
    const harness = harnessFor(t);
    await assert.rejects(
      () => receive(harness, { id: 424242, status_type: 'working', leads: [{ id: 888888 }], provider }),
      (err) => err.code === 'LEAD_MAPPING_NOT_FOUND'
    );
    assert.deepEqual(harness.oemWrites, []);
  }
});

test('provider reconciliation: lead ids still win over provider_id', async (t) => {
  const harness = harnessFor(t);
  harness.db.tables.lead_integrations.push({ integration_id: '1000', zoho_lead_id: 'ZL2', dealer_code: 'AU999', external_crm_lead_id: '100002', sync_status: 'SYNCED' });
  harness.db.tables.leads.push({ ...LEAD, crm_record_id: 'ZL2', enquiry_id: 'ENQ-2', sync_status: 'SYNCED' });
  await receive(harness, { id: 200001, status_type: 'working', leads: [{ id: '100002' }], provider: { name: 'MG Leads Exchange', provider_id: 'ENQ-1' } });
  assert.deepEqual(harness.oemWrites.map((w) => w.zohoLeadId), ['ZL2']);
});

// Shape of a real v3 update (Dealer Studio, 25 Nov 2026): the root `provider` is the
// platform name as a string, and MG's provider sits on each lead as { id, name }.
const LIVE_SHAPE = {
  id: 424242,
  provider: 'Dealer Studio',
  status_type: 'Working',
  lead_status_option: { id: 4746, name: 'Attempted Contact', status_type: 'working' },
  leads: [{ id: 888888, provider: { id: 'ENQ-1', name: 'MG Leads Exchange' } }],
};

test('live v3 shape: the provider is read from leads[].provider { id, name }', () => {
  assert.deepEqual(translateDealerStudioWebhook(LIVE_SHAPE).provider, { name: 'MG Leads Exchange', providerId: 'ENQ-1' });
  // A root provider object still wins over the per-lead one.
  const both = { ...LIVE_SHAPE, provider: { name: 'MG Leads Exchange', provider_id: 'ENQ-ROOT' } };
  assert.equal(translateDealerStudioWebhook(both).provider.providerId, 'ENQ-ROOT');
  // MG's provider is preferred when a cluster carries leads from several providers.
  const mixed = { ...LIVE_SHAPE, leads: [{ id: 1, provider: { id: 'X-9', name: 'Carsales' } }, ...LIVE_SHAPE.leads] };
  assert.equal(translateDealerStudioWebhook(mixed).provider.providerId, 'ENQ-1');
  // The platform string alone is not a provider.
  assert.equal(translateDealerStudioWebhook({ id: 1, provider: 'Dealer Studio', leads: [{ id: 2 }] }).provider, null);
});

test('live v3 shape: unknown lead ids are matched through leads[].provider.id', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, LIVE_SHAPE);
  assert.deepEqual(harness.oemWrites.map((w) => w.zohoLeadId), ['ZL1']);
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
});

test('live v3 shape: another provider on the lead is not matched', async (t) => {
  const harness = harnessFor(t);
  const other = { ...LIVE_SHAPE, leads: [{ id: 888888, provider: { id: 'ENQ-1', name: 'Carsales' } }] };
  await assert.rejects(() => receive(harness, other), (err) => err.code === 'LEAD_MAPPING_NOT_FOUND');
  assert.deepEqual(harness.oemWrites, []);
});

// --------------------------------------------------------------- 10. regression

test('other CRM types are untouched by the Dealer Studio rules', () => {
  const genericMappings = [
    { source_field: 'nature_of_enquiry', target_field: 'category', data_type: 'string', required: true },
    { source_field: 'email_address', target_field: 'email', data_type: 'string', required: true },
    { source_field: 'lead_status', target_field: 'status', data_type: 'string', required: true },
  ];
  const statusMappings = [{ source_status: 'Not Contacted', target_status: 'New', direction: 'ZOHO_TO_EXTERNAL' }];
  for (const crmType of ['GENERIC_REST', 'ZOHO_CRM']) {
    const payload = crmIntegrationService._test.buildOutboundPayload({ ...SALES_LEAD }, genericMappings, statusMappings, { crmType, operation: 'CREATE_LEAD' });
    assert.deepEqual(payload, { category: 'Test Drive', email: 'jane@example.com', status: 'New' }, crmType);
  }
});

test('other CRM types still send their status; only Dealer Studio treats every status as MG-only', () => {
  const pathPolicy = require('../services/integrations/pathPolicyService');
  assert.equal(pathPolicy.isMgOnlyStatusFor('Contacted', 'DEALER_STUDIO'), true);
  assert.equal(pathPolicy.isMgOnlyStatusFor('Contacted', 'GENERIC_REST'), false);
  assert.equal(pathPolicy.isMgOnlyStatusFor('Contacted', 'FUSION_SD'), false);
  assert.equal(pathPolicy.isMgOnlyStatusFor('Update Pending', 'GENERIC_REST'), true);
});

test('nestDottedKeys: the shared helper keeps Fusion behaviour and refuses unsafe paths', () => {
  assert.deepEqual(nestDottedKeys({ a: 1, 'b.c': 2, 'b.d': 3 }), { a: 1, b: { c: 2, d: 3 } });
  assert.deepEqual(nestDottedKeys({ 'x.__proto__.y': 1, 'constructor.prototype.z': 2 }), {});
  assert.equal(({}).y, undefined);
});

// ------------------------------------------------ the UI preset mirrors the backend

test('the admin UI default map mirrors dealerStudioMappings.js (the two deployables share no code)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const jsx = fs.readFileSync(path.join(__dirname, '../../../mg-motor-web/src/pages/Dealers/crmConfig/constants.js'), 'utf8');
  const block = (name) => jsx.slice(jsx.indexOf(`const ${name} = [`), jsx.indexOf('];', jsx.indexOf(`const ${name} = [`)));
  const fields = block('DEALER_STUDIO_DEFAULT_FIELD_MAPPINGS');
  const uiFields = [...fields.matchAll(/source_field: "([^"]+)", target_field: "([^"]+)", data_type: "([^"]+)", required: (true|false)/g)]
    .map(([, source_field, target_field, data_type, required]) => ({ source_field, target_field, data_type, required: required === 'true' }));
  assert.deepEqual(uiFields, FIELD_PRESET.map(({ source_field, target_field, data_type, required }) => ({ source_field, target_field, data_type, required })));

  const statuses = block('DEALER_STUDIO_DEFAULT_STATUS_MAPPINGS');
  const uiStatuses = [...statuses.matchAll(/source_status: "([^"]+)", target_status: "([^"]+)", inbound_only: true/g)]
    .map(([, mg_status, dealer_status]) => ({ dealer_status, mg_status }));
  assert.deepEqual(uiStatuses, INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({ dealer_status, mg_status })));
});

test('a mapped mobile number is also sent as phone, which Dealer Studio requires', () => {
  const out = applyDealerStudioPayloadRules({ email: 'a@b.co', mobile: '0400000000' }, SALES_LEAD, MAPPINGS);
  assert.equal(out.phone, '0400000000');
  assert.equal(out.mobile, '0400000000');
  const kept = applyDealerStudioPayloadRules({ email: 'a@b.co', phone: '0411111111', mobile: '0400000000' }, SALES_LEAD, MAPPINGS);
  assert.equal(kept.phone, '0411111111'); // an explicit phone is never overwritten
  const none = applyDealerStudioPayloadRules({ email: 'a@b.co' }, SALES_LEAD, MAPPINGS);
  assert.ok(!('phone' in none));
});

test('a post with no status_type maps Dealer Studio default names (Contacted, Spam) onto their types', () => {
  const { translateDealerStudioWebhook } = require('../services/integrations/adapters/dealerStudioInbound');
  const of = (status) => translateDealerStudioWebhook({ id: 1, status, leads: [{ id: 2 }] }, []).record.status;
  assert.equal(of('Contacted'), 'working');
  assert.equal(of('Spam'), 'invalid');
  assert.equal(of('New'), 'New');
  assert.equal(translateDealerStudioWebhook({ id: 1, status_type: 'Lost', status: 'Contacted' }, []).record.status, 'lost');
});

test('converted then delivered: the second post is a no-op, and a re-posted test drive does not undo the order', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, { id: 200001, status_type: 'converted', leads: [{ id: DS_LEAD_ID }] });
  const again = await receive(harness, { id: 200001, status_type: 'delivered', leads: [{ id: DS_LEAD_ID }], test_drives: [{ status: 'Completed' }] });
  assert.equal(again.skipped, true);
  assert.equal(harness.oemWrites.length, 1);
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Purchase');
});

test('translator: converted/delivered (by type, or by default name when no type) give the Retail Order outcome and no status', () => {
  const { translateDealerStudioWebhook: tr, RETAIL_ORDER_OUTCOME } = require('../services/integrations/adapters/dealerStudioInbound');
  for (const body of [{ status_type: 'Converted' }, { status_type: 'delivered', status: 'Handed over' }, { status: 'Converted' }, { lead_status_option: { status_type: 'delivered' } }]) {
    const out = tr({ id: 1, leads: [{ id: 2 }], ...body }, []);
    assert.equal(out.outcome, RETAIL_ORDER_OUTCOME);
    assert.equal(out.hasStatus, false);
    assert.equal(out.hasUpdate, true);
    assert.deepEqual(out.record, { enquiry_outcome: 'Purchase' });
  }
  // a renamed status that still has a non-sale type is not a sale
  assert.equal(tr({ id: 1, status_type: 'working', status: 'Converted' }, []).outcome, null);
});

test('first name and last name are sent as first_name and last_name (Dealer Studio, 3 Nov 2026), never as name', () => {
  const out = applyDealerStudioPayloadRules({ first_name: 'Jane', last_name: 'Citizen', email: 'a@b.co', mobile: '0400000000' }, SALES_LEAD, MAPPINGS);
  assert.equal(out.first_name, 'Jane');
  assert.equal(out.last_name, 'Citizen');
  assert.equal('name' in out, false);
});

// ------------------------------------------- lock contention and the create notice

const outboundSyncClaimService = require('../services/integrations/outboundSyncClaimService');

// The lead's lock reads as busy for the first `busyCalls` attempts (Infinity = never freed),
// then the real lock is used. Returns how many attempts were made.
function lockBusyFor(t, busyCalls) {
  const real = outboundSyncClaimService.withOutboundSyncClaim;
  const state = { attempts: 0 };
  outboundSyncClaimService.withOutboundSyncClaim = async (...args) => {
    state.attempts += 1;
    if (state.attempts <= busyCalls) return { skipped: true, reason: 'CONCURRENT_SYNC_IN_PROGRESS' };
    return real(...args);
  };
  t.after(() => { outboundSyncClaimService.withOutboundSyncClaim = real; });
  return state;
}

test('a Dealer Studio post that lands while the lead is locked waits and is applied, not held', async (t) => {
  const harness = harnessFor(t);
  crmIntegrationService._test.setDealerStudioClaimRetryDelays([5, 5, 5]);
  t.after(() => crmIntegrationService._test.setDealerStudioClaimRetryDelays([700, 1200, 1500]));
  const lock = lockBusyFor(t, 2); // busy twice, free on the third attempt
  const result = await receive(harness, { id: 200001, status_type: 'working', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(result.held, undefined, JSON.stringify(result));
  assert.equal(lock.attempts, 3);
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
  assert.equal(harness.db.tables.integration_logs.filter((row) => row.error_message === 'CONCURRENT_UPDATE_IN_PROGRESS').length, 0);
});

test('a lock that is never freed still ends as a held post once the waits run out', async (t) => {
  const harness = harnessFor(t);
  crmIntegrationService._test.setDealerStudioClaimRetryDelays([5, 5]);
  t.after(() => crmIntegrationService._test.setDealerStudioClaimRetryDelays([700, 1200, 1500]));
  const lock = lockBusyFor(t, Infinity);
  const result = await receive(harness, { id: 200001, status_type: 'working', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(result.held, true);
  assert.equal(result.reason, 'CONCURRENT_SYNC_IN_PROGRESS');
  assert.equal(lock.attempts, 3); // the first try plus the two waits
  assert.equal(harness.db.tables.leads[0].lead_status, 'Not Contacted');
  assert.equal(harness.db.tables.integration_logs.filter((row) => row.error_message === 'CONCURRENT_UPDATE_IN_PROGRESS').length, 1);
});

test('the create log names the fields sent and never their values', () => {
  const { describeLeadFields } = dealerStudioAdapter._test;
  const names = describeLeadFields({ first_name: 'Jane', email: 'jane@example.com', fields: { model: 'MG4', make: 'MG' }, address_attributes: { postcode: '3000' }, category: 'General Enquiry' });
  assert.deepEqual(names, ['address_attributes.postcode', 'category', 'email', 'fields.make', 'fields.model', 'first_name']);
  assert.equal(JSON.stringify(names).includes('Jane'), false);
  assert.equal(JSON.stringify(names).includes('3000'), false);
});

// ------------------------------------------- dealer edits that come back to MG (field level)

const edited = (body) => ({ id: 200001, leads: [{ id: DS_LEAD_ID }], ...body });
const holds = (harness, code) => harness.db.tables.integration_logs.filter((row) => row.error_message === code).length;

test('a name edit is applied to MG (Happy 5) as First_Name and Last_Name', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, edited({ contact: { first_name: 'Janet', last_name: 'Citizen-Smith' } }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: { First_Name: 'Janet', Last_Name: 'Citizen-Smith' } }]);
  assert.equal(harness.db.tables.leads[0].customer_name, 'Janet Citizen-Smith');
  assert.equal(harness.db.tables.leads[0].lead_status, 'Not Contacted');
});

test('a name edit re-posted with the unchanged status is Happy 5, not Happy 2', async (t) => {
  const harness = harnessFor(t, { lead: { lead_status: 'Contacted' } });
  const result = await receive(harness, edited({ status_type: 'working', contact: { first_name: 'Janet', last_name: 'Citizen' } }));
  assert.equal(result.scenarioCode, 'Happy 5', JSON.stringify(result));
  assert.equal(harness.oemWrites.length, 1);
  assert.equal(harness.oemWrites[0].fields.First_Name, 'Janet');
  assert.equal(Object.hasOwn(harness.oemWrites[0].fields, 'Lead_Status'), false, 'the unchanged status is not written');
  assert.equal(Object.hasOwn(harness.oemWrites[0].fields, 'First_Action_Date'), false, 'a field edit is not a first action');
  assert.equal(harness.db.tables.integration_logs.at(-1).happy_unhappy_path_name, 'Happy 5');
});

test('a real status change in the same post is still Happy 2', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, edited({ status_type: 'working', contact: { first_name: 'Janet', last_name: 'Citizen' } }));
  assert.equal(result.scenarioCode, 'Happy 2', JSON.stringify(result));
  assert.equal(harness.db.tables.leads[0].lead_status, 'Contacted');
  assert.equal(harness.db.tables.integration_logs.at(-1).happy_unhappy_path_name, 'Happy 2');
});

test('the same name in other spacing or case is not an edit', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, edited({ contact: { first_name: ' jane ', last_name: 'CITIZEN' } }));
  assert.deepEqual(result, { skipped: true, reason: 'NO_CHANGES' });
  assert.deepEqual(harness.oemWrites, []);
});

test('postcode and marketing opt-in edits are applied', async (t) => {
  const harness = harnessFor(t, { lead: { receive_marketing_updates: 'false' } });
  await receive(harness, edited({ contact: { postcode: '3100' }, leads: [{ id: DS_LEAD_ID, opt_in: true }] }));
  assert.equal(harness.oemWrites.length, 1);
  assert.equal(harness.oemWrites[0].fields.Postcode, '3100');
  assert.equal(harness.oemWrites[0].fields.Receive_Offers_Updates, true);
});

test('a dealer mobile in another format is the same number, not a conflict', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, edited({ contact: { mobile_phone: '+61 412 345 678' } }));
  assert.deepEqual(result, { skipped: true, reason: 'NO_CHANGES' });
  assert.deepEqual(harness.oemWrites, []);
  assert.equal(holds(harness, 'OWNERSHIP_CONFLICT'), 0);
});

test('a genuinely different mobile or email stays held by MG ownership policy (Unhappy 6), never written', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, edited({ contact: { mobile_phone: '0499999999', email: 'new@example.com' } }));
  assert.equal(result.reason, 'OWNERSHIP_CONFLICT');
  assert.deepEqual(harness.oemWrites, []);
  assert.equal(holds(harness, 'OWNERSHIP_CONFLICT'), 1);
});

test('model and variant are applied only when they are in MG\'s lists, in MG\'s spelling', async (t) => {
  const ok = harnessFor(t);
  await receive(ok, edited({ cars: [{ make: 'MG', model: 'mg hs', badge: 'excite x' }] }));
  assert.deepEqual(ok.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Enquiry_Model: 'MG HS', Variant: 'Excite X' } }]);

  const unknown = harnessFor(t);
  const result = await receive(unknown, edited({ cars: [{ make: 'MG', model: 'Atlantis', badge: 'Deluxe' }] }));
  assert.deepEqual(unknown.oemWrites, []);
  assert.deepEqual(result, { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' });
});

test('a status change and a field edit in one post are written together', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, edited({ status_type: 'working', contact: { postcode: '3200' } }));
  assert.equal(harness.oemWrites.length, 1);
  assert.deepEqual(harness.oemWrites[0].fields, { Lead_Status: 'Contacted', Postcode: '3200' });
});

test('missing contact values never clear anything in MG', async (t) => {
  const harness = harnessFor(t);
  const result = await receive(harness, edited({ contact: { first_name: '', last_name: '', email: '', postcode: null } }));
  assert.deepEqual(result, { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' });
  assert.deepEqual(harness.oemWrites, []);
});

// ------------------------------------------- a cluster of several leads: contact edits go to one lead only

// Dealer Studio groups leads that share a contact detail and posts ONE name for the group.
// A second MG lead (ZL2, Dealer Studio lead 100002) is added to the cluster.
function clusterHarness(t) {
  const harness = harnessFor(t);
  harness.db.tables.leads.push({ ...harness.db.tables.leads[0], crm_record_id: 'ZL2', enquiry_id: 'ENQ-2', customer_name: 'Other Person' });
  harness.db.tables.lead_integrations.push({ ...harness.db.tables.lead_integrations[0], zoho_lead_id: 'ZL2', external_crm_lead_id: '100002' });
  return harness;
}
const clusterPost = (body) => ({ id: 200001, leads: [{ id: DS_LEAD_ID }, { id: '100002' }], ...body });
const nameOf = (harness, id) => harness.db.tables.leads.find((row) => row.crm_record_id === id).customer_name;

test('cluster of two leads, no owner named: the status reaches both, the contact name reaches neither', async (t) => {
  const harness = clusterHarness(t);
  await receive(harness, clusterPost({ status_type: 'Working', contact: { first_name: 'Janet', last_name: 'Latest' } }));
  assert.equal(harness.db.tables.leads.find((row) => row.crm_record_id === 'ZL1').lead_status, 'Contacted');
  assert.equal(harness.db.tables.leads.find((row) => row.crm_record_id === 'ZL2').lead_status, 'Contacted');
  assert.equal(nameOf(harness, 'ZL1'), 'Jane Citizen');
  assert.equal(nameOf(harness, 'ZL2'), 'Other Person');
});

test('cluster of two leads: a contact-only post with no owner changes nothing and says so', async (t) => {
  const harness = clusterHarness(t);
  const result = await receive(harness, clusterPost({ contact: { first_name: 'Janet', last_name: 'Latest' } }));
  assert.deepEqual(result, { ok: true, skipped: true, reason: 'CLUSTER_EDITS_NOT_ASSIGNED' });
  assert.deepEqual(harness.oemWrites, []);
});

test('cluster of two leads: the lead named by the enquiry id takes the contact name, the other keeps its own', async (t) => {
  const harness = clusterHarness(t);
  await receive(harness, clusterPost({
    provider: { name: 'MG Leads Exchange', provider_id: 'ENQ-2' },
    status_type: 'Working', contact: { first_name: 'Janet', last_name: 'Latest' },
  }));
  assert.equal(nameOf(harness, 'ZL2'), 'Janet Latest');
  assert.equal(nameOf(harness, 'ZL1'), 'Jane Citizen');
  assert.equal(harness.db.tables.leads.find((row) => row.crm_record_id === 'ZL1').lead_status, 'Contacted');
});

test('a cluster of one lead still takes the contact name as before', async (t) => {
  const harness = harnessFor(t);
  await receive(harness, edited({ contact: { first_name: 'Janet', last_name: 'Solo' } }));
  assert.equal(harness.db.tables.leads[0].customer_name, 'Janet Solo');
});
