'use strict';

process.env.ZOHO_CLIENT_ID = process.env.ZOHO_CLIENT_ID || 'test-client-id';
process.env.ZOHO_CLIENT_SECRET = process.env.ZOHO_CLIENT_SECRET || 'test-client-secret';
process.env.ZOHO_REFRESH_TOKEN = process.env.ZOHO_REFRESH_TOKEN || 'test-refresh-token';
process.env.ZOHO_API_DOMAIN = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.in';
process.env.ZOHO_ACCOUNTS_DOMAIN = process.env.ZOHO_ACCOUNTS_DOMAIN || 'https://accounts.zoho.in';
process.env.ZOHO_WEBHOOK_TOKEN = process.env.ZOHO_WEBHOOK_TOKEN || 'test-webhook-token';

// MG weekly meeting, 15 Dec 2026: a lead whose Enquiry Status becomes Not
// Qualified is closed, so its Enquiry Outcome is Lost (not Outcome Pending)
// and its Closed Date (Sold_Date) is the day the status became Not Qualified.

const test = require('node:test');
const assert = require('node:assert/strict');

const fixtures = require('./helpers/fusionFixtures');
const { setupOutbound } = require('./helpers/outboundHarness');
const { createInMemoryZcql } = require('./helpers/inMemoryZcql');
const { FIELD_PRESET: FUSION_FIELDS, STATUS_PRESET: FUSION_STATUSES } = require('./helpers/fusionPresets');
const { FIELD_PRESET: DS_FIELDS, INBOUND_STATUS_PRESET } = require('../services/integrations/adapters/dealerStudioMappings');
const oemCrmService = require('../services/zohoCrmService');
const crmIntegrationService = require('../services/integrations/crmIntegrationService');
const { leadActivityDateFields } = require('../services/integrations/oemLeadWriteBack');
const { backfillNotQualifiedOutcome, missingClosingFields } = require('../services/integrations/notQualifiedOutcomeBackfillService');

function withFusionV2(t) {
  const before = process.env.FUSION_INBOUND_V2;
  process.env.FUSION_INBOUND_V2 = 'true';
  t.after(() => {
    if (before === undefined) delete process.env.FUSION_INBOUND_V2;
    else process.env.FUSION_INBOUND_V2 = before;
  });
}

function fusionHarness(t, lead = {}) {
  withFusionV2(t);
  const harness = setupOutbound(t, { lead: { lead_status: 'Contacted', ...lead } });
  harness.db.tables.integration_field_mappings.splice(0, Infinity, ...FUSION_FIELDS);
  harness.db.tables.integration_status_mappings.splice(0, Infinity, ...FUSION_STATUSES);
  harness.db.tables.notifications = [];
  return harness;
}

const DS_LEAD_ID = '100001';

function dealerStudioHarness(t, lead = {}) {
  const harness = setupOutbound(t, {
    integration: { crm_type: 'DEALER_STUDIO', base_url: 'https://8.8.8.8', create_lead_endpoint: '/api/v1/leads', inbound_enabled: true, webhook_enabled: true },
    mapping: { external_crm_lead_id: DS_LEAD_ID },
    lead: { lead_status: 'Contacted', ...lead },
  });
  harness.db.tables.integration_field_mappings.splice(0, Infinity,
    ...DS_FIELDS.map(({ note, ...row }) => ({ integration_id: '1000', ...row })));
  harness.db.tables.integration_status_mappings.splice(0, Infinity, ...INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({
    integration_id: '1000', source_status: dealer_status, target_status: mg_status, direction: 'EXTERNAL_TO_ZOHO',
  })));
  harness.db.tables.notifications = [];
  return harness;
}

const receive = (harness, payload, integration = harness.integration) =>
  crmIntegrationService.processInboundWebhook(harness.db.app, integration, payload, oemCrmService);

// MG's record as read before the activity dates are stamped.
function mgRecord(t, record = {}) {
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{ id: 'ZL1', ...record }]);
}

// ------------------------------------------------------------ live inbound path

test('Dealer Studio "invalid" sets Not Qualified, Outcome Lost and the Closed Date of the change', async (t) => {
  const harness = dealerStudioHarness(t, { enquiry_outcome: 'No Outcome' });
  mgRecord(t, { First_Action_Date: '2026-12-01' });
  // 10 Dec 01:00 UTC is 10 Dec 12:00 in Sydney.
  const result = await receive(harness, { id: 200001, status_type: 'invalid', updated_at: '2026-12-10T01:00:00Z', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(result.ok, true);
  assert.deepEqual(harness.oemWrites, [{ zohoLeadId: 'ZL1', fields: {
    Lead_Status: 'Not Qualified', Enquiry_Outcome: 'Lost', Sold_Date: '2026-12-10',
  } }]);
  assert.equal(harness.db.tables.leads[0].enquiry_outcome, 'Lost');
});

test('Fusion "Prospect Lost" (MG Not Qualified) closes the lead as Lost, dated by the dealer', async (t) => {
  const harness = fusionHarness(t);
  mgRecord(t, { First_Action_Date: '2026-12-01' });
  await receive(harness, fixtures.inboundFlatWebhookPayload({ status: 'Prospect Lost', pushed_at: '2026-12-09T22:00:00Z' }));
  assert.deepEqual(harness.oemWrites[0].fields, { Lead_Status: 'Not Qualified', Enquiry_Outcome: 'Lost', Sold_Date: '2026-12-10' });
});

test('a GENERIC_REST / Zoho dealer that sets Not Qualified also closes the lead as Lost', async (t) => {
  const harness = fusionHarness(t);
  harness.db.tables.dealer_integrations[0].crm_type = 'GENERIC_REST';
  const integration = { ...harness.integration, crm_type: 'GENERIC_REST' };
  await receive(harness, { id: fixtures.FUSION_TEST_LEAD_ID, enquiryStatus: 'Prospect Lost' }, integration);
  assert.deepEqual(harness.oemWrites[0].fields, { Lead_Status: 'Not Qualified', Enquiry_Outcome: 'Lost' });
});

test('a Test Drive outcome gives way to Lost when the dealer disqualifies the lead', async (t) => {
  const harness = dealerStudioHarness(t, { enquiry_outcome: 'Test Drive' });
  await receive(harness, { id: 200001, status_type: 'invalid', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(harness.oemWrites[0].fields.Enquiry_Outcome, 'Lost');
});

for (const outcome of ['Purchase', 'Fleet Order', 'On-Sold', 'Lost']) {
  test(`Not Qualified never replaces an outcome the lead already has (${outcome})`, async (t) => {
    const harness = dealerStudioHarness(t, { enquiry_outcome: outcome });
    await receive(harness, { id: 200001, status_type: 'invalid', leads: [{ id: DS_LEAD_ID }] });
    assert.deepEqual(harness.oemWrites[0].fields, { Lead_Status: 'Not Qualified' });
    assert.equal(harness.db.tables.leads[0].enquiry_outcome, outcome);
  });
}

test('an existing Closed Date is never replaced', async (t) => {
  const harness = dealerStudioHarness(t);
  mgRecord(t, { First_Action_Date: '2026-12-01', Sold_Date: '2026-12-02' });
  await receive(harness, { id: 200001, status_type: 'invalid', updated_at: '2026-12-10T01:00:00Z', leads: [{ id: DS_LEAD_ID }] });
  assert.equal(harness.oemWrites[0].fields.Sold_Date, undefined);
});

test('Unhappy 9 (spam / junk, normalised to Not Qualified) closes the lead as Lost too', async (t) => {
  const harness = fusionHarness(t);
  harness.db.tables.dealer_integrations[0].crm_type = 'GENERIC_REST';
  harness.db.tables.integration_status_mappings.push({
    integration_id: '1000', source_status: 'Junk Lead', target_status: 'Junk Lead', direction: 'EXTERNAL_TO_ZOHO',
  });
  const integration = { ...harness.integration, crm_type: 'GENERIC_REST' };
  await receive(harness, { id: fixtures.FUSION_TEST_LEAD_ID, enquiryStatus: 'Junk Lead' }, integration);
  assert.deepEqual(harness.oemWrites[0].fields, { Lead_Status: 'Not Qualified', Enquiry_Outcome: 'Lost' });
});

// -------------------------------------------------------- activity date stamping

test('leadActivityDateFields: a Not Qualified status stamps the Closed Date with the event day', async () => {
  const crm = { fetchOemLeadsByIds: async () => [{ id: 'ZL1', First_Action_Date: '2026-12-01' }] };
  const fields = await leadActivityDateFields(crm, 'ZL1', { lead_status: 'Not Qualified' }, new Date('2026-12-14T20:00:00Z'));
  assert.deepEqual(fields, { Sold_Date: '2026-12-15' });
});

// --------------------------------------------------------------------- backfill

test('missingClosingFields: an open outcome becomes Lost and the Closed Date is the status change day', () => {
  assert.deepEqual(missingClosingFields({ Enquiry_Outcome: 'No Outcome', Last_Status_Changed: '2026-12-01T22:30:00+00:00' }),
    { Enquiry_Outcome: 'Lost', Sold_Date: '2026-12-02' });
  assert.deepEqual(missingClosingFields({ Enquiry_Outcome: 'Purchase', Sold_Date: '2026-11-01' }), {});
  assert.deepEqual(missingClosingFields({ Enquiry_Outcome: null, Sold_Date: '2026-11-01' }), { Enquiry_Outcome: 'Lost' });
});

function backfillDb() {
  return createInMemoryZcql({
    leads: [
      { crm_record_id: 'A', dealer_code: 'D1', lead_status: 'Not Qualified', enquiry_outcome: 'No Outcome', sync_status: 'SYNCED' },
      { crm_record_id: 'B', dealer_code: 'D1', lead_status: 'Not Qualified', enquiry_outcome: '', sync_status: 'DUPLICATE_LINKED' },
      { crm_record_id: 'C', dealer_code: 'D2', lead_status: 'Not Qualified', enquiry_outcome: 'Purchase', sync_status: 'SYNCED' },
      { crm_record_id: 'D', dealer_code: 'D2', lead_status: 'Not Qualified', enquiry_outcome: '', sync_status: 'SYNCED' },
      { crm_record_id: 'E', dealer_code: 'D2', lead_status: 'Contacted', enquiry_outcome: '', sync_status: 'SYNCED' },
    ],
  });
}

function liveMg(t) {
  const live = {
    A: { id: 'A', Lead_Status: 'Not Qualified', Enquiry_Outcome: 'No Outcome', Last_Status_Changed: '2026-12-08T03:00:00+00:00' },
    C: { id: 'C', Lead_Status: 'Not Qualified', Enquiry_Outcome: 'Purchase', Sold_Date: '2026-11-20' },
    D: { id: 'D', Lead_Status: 'Contacted', Enquiry_Outcome: null }, // changed in MG since the mirror synced
  };
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async (ids) => ids.map((id) => live[id]).filter(Boolean));
  const writes = [];
  t.mock.method(oemCrmService, 'updateOemLead', async (id, fields) => { writes.push({ id, fields }); return {}; });
  return writes;
}

test('backfill: closes only leads still Not Qualified in MG, skipping duplicates and closed ones', async (t) => {
  const db = backfillDb();
  const writes = liveMg(t);
  const result = await backfillNotQualifiedOutcome(db.app, {});
  assert.deepEqual(writes, [{ id: 'A', fields: { Enquiry_Outcome: 'Lost', Sold_Date: '2026-12-08' } }]);
  assert.equal(db.tables.leads[0].enquiry_outcome, 'Lost', 'the mirror follows, so nothing is sent to the dealer');
  assert.deepEqual(result.skipped.map((s) => [s.crmRecordId, s.reason]), [
    ['C', 'ALREADY_CLOSED'], ['D', 'NOT_NOT_QUALIFIED_IN_OEM_CRM'],
  ]);
  assert.equal(result.done, true);
});

test('backfill: a dry run writes nothing', async (t) => {
  const db = backfillDb();
  const writes = liveMg(t);
  const result = await backfillNotQualifiedOutcome(db.app, { dryRun: true });
  assert.equal(writes.length, 0);
  assert.equal(result.updated.length, 1);
  assert.equal(db.tables.leads[0].enquiry_outcome, 'No Outcome');
});
