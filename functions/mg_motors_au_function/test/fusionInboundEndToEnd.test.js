'use strict';

process.env.ZOHO_CLIENT_ID = process.env.ZOHO_CLIENT_ID || 'test-client-id';
process.env.ZOHO_CLIENT_SECRET = process.env.ZOHO_CLIENT_SECRET || 'test-client-secret';
process.env.ZOHO_REFRESH_TOKEN = process.env.ZOHO_REFRESH_TOKEN || 'test-refresh-token';
process.env.ZOHO_API_DOMAIN = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.in';
process.env.ZOHO_ACCOUNTS_DOMAIN = process.env.ZOHO_ACCOUNTS_DOMAIN || 'https://accounts.zoho.in';
process.env.ZOHO_WEBHOOK_TOKEN = process.env.ZOHO_WEBHOOK_TOKEN || 'test-webhook-token';

// Acceptance for Batch 5 (FUSION_REMEDIATION_PLAN.md): Happy 2 for a Fusion
// dealer (Buckby MG, 725001, and every other Fusion dealer) re-saved with the
// Batch 4 presets. A webhook signed the Standard Webhooks way (by the Batch 0
// test signer, written independently of the verifier) goes through the real
// route, verifier, translator and inbound path to MG.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const catalyst = require('zcatalyst-sdk-node');

const fixtures = require('./helpers/fusionFixtures');
const { setupOutbound } = require('./helpers/outboundHarness');
const { FIELD_PRESET, STATUS_PRESET } = require('./helpers/fusionPresets');
const { signStandardWebhook, generateSigningSecret } = require('./helpers/standardWebhooksSigner');
const integrationAuthService = require('../services/integrations/integrationAuthService');
const crmAdapterFactory = require('../services/integrations/crmAdapterFactory');
const fusionSdAdapter = require('../services/integrations/adapters/fusionSdAdapter');
const webhookRoutes = require('../routes/webhookRoutes');

const SECRET = generateSigningSecret();

function withFlag(t, value) {
  const before = process.env.FUSION_INBOUND_V2;
  if (value === null) delete process.env.FUSION_INBOUND_V2;
  else process.env.FUSION_INBOUND_V2 = value;
  t.after(() => {
    if (before === undefined) delete process.env.FUSION_INBOUND_V2;
    else process.env.FUSION_INBOUND_V2 = before;
  });
}

async function buckby(t, { mgStatus = 'Contacted', flag = 'true' } = {}) {
  withFlag(t, flag);
  const harness = setupOutbound(t, { lead: { lead_status: mgStatus } });
  harness.db.tables.integration_field_mappings.splice(0, Infinity, ...FIELD_PRESET);
  harness.db.tables.integration_status_mappings.splice(0, Infinity, ...STATUS_PRESET);
  harness.db.tables.notifications = [];
  harness.db.tables.webhook_events = [];
  Object.assign(harness.db.tables.dealer_integrations[0], { inbound_enabled: true, webhook_enabled: true });
  t.mock.method(catalyst, 'initialize', () => harness.db.app);
  t.mock.method(integrationAuthService, 'getDecryptedCredential', async (app, id, type) =>
    (type === 'WEBHOOK_SIGNING_SECRET' ? SECRET : null));

  const server = express();
  server.use(webhookRoutes);
  const listener = await new Promise((resolve) => {
    const l = server.listen(0, '127.0.0.1', () => resolve(l));
  });
  t.after(() => listener.close());

  const deliver = async (payload, { secret = SECRET, timestamp, tamper, contentType = 'application/json' } = {}) => {
    const signed = signStandardWebhook({ secret, timestamp, body: payload });
    const response = await fetch(`http://127.0.0.1:${listener.address().port}/webhooks/dealers/AU999`, {
      method: 'POST',
      headers: { 'Content-Type': contentType, ...signed.headers },
      body: tamper ? tamper(signed.body) : signed.body,
    });
    return { status: response.status, body: await response.json(), id: signed.headers['webhook-id'] };
  };
  return { ...harness, deliver };
}

test('Happy 2: a signed Fusion "Lost" reaches MG; the event is stored under its webhook-id', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost', first_name: 'Other', lead_source: 'Walk In' }));
  assert.equal(result.status, 200);
  assert.equal(result.body.result.scenarioCode, 'Happy 2');
  assert.deepEqual(h.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Lost Lead', Enquiry_Outcome: 'Lost' } }]);
  assert.equal(h.db.tables.leads[0].nature_of_enquiry, 'Test Drive');
  assert.equal(h.logs().find((log) => log.status === 'SUCCESS').happy_unhappy_path_name, 'Happy 2');
  const event = h.db.tables.webhook_events[0];
  assert.equal(event.event_id, result.id);
  assert.equal(event.processing_status, 'SUCCESS');
});

test('Happy 2: a signed "Prospect Lost" sets MG to Not Qualified', async (t) => {
  const h = await buckby(t, { mgStatus: 'Follow-up 2' });
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Prospect Lost' }));
  assert.equal(result.status, 200);
  assert.deepEqual(h.oemWrites[0].fields, { Lead_Status: 'Not Qualified', Enquiry_Outcome: 'Lost' });
});

test('a signed Fusion "Open" for a progressed lead is acknowledged and changes nothing', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Open' }));
  assert.equal(result.status, 200);
  assert.equal(h.oemWrites.length, 0);
  assert.equal(h.logs().length, 0);
  assert.equal(h.alerts.mock.callCount(), 0);
});

test('a signed Fusion "Won" is acknowledged and sets the outcome to Retail Order, not the status', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Won' }));
  assert.equal(result.status, 200);
  assert.deepEqual(h.oemWrites.map((w) => w.fields), [{ Enquiry_Outcome: 'Purchase' }]);
  assert.equal(h.alerts.mock.callCount(), 0);
});

test('a tampered body, another secret or a stale timestamp is refused with 401 and nothing is written', async (t) => {
  const h = await buckby(t);
  const payload = fixtures.inboundFlatWebhookPayload({ status: 'Lost' });
  const tampered = await h.deliver(payload, { tamper: (body) => body.replace('Lost', 'Open') });
  const otherSecret = await h.deliver(payload, { secret: generateSigningSecret() });
  const stale = await h.deliver(payload, { timestamp: Math.floor(Date.now() / 1000) - 600 });
  assert.deepEqual([tampered.status, otherSecret.status, stale.status], [401, 401, 401]);
  assert.equal(h.oemWrites.length, 0);
  assert.equal(h.db.tables.webhook_events.length, 0, 'refused before anything is recorded');
});

test('a webhook for a lead MG never sent (dealer-created) is held as Unhappy 7 and answered 202 (Q17)', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ lead_id: 'lead_DEALER_OWN', status: 'Open' }));
  assert.equal(result.status, 202);
  assert.equal(h.logs()[0].happy_unhappy_path_name, 'Unhappy 7');
  assert.equal(h.db.tables.webhook_events[0].processing_status, 'PENDING');
});

test('flag off: a Standard Webhooks delivery is refused (401) and nothing changes, as today', async (t) => {
  const h = await buckby(t, { flag: null });
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost' }));
  assert.equal(result.status, 401);
  assert.equal(h.oemWrites.length, 0);
});

test('fusionSdAdapter declares webhook support only with FUSION_INBOUND_V2 on; getLead stays unsupported', (t) => {
  withFlag(t, null);
  assert.equal(fusionSdAdapter.capabilities.webhook, false);
  assert.equal(crmAdapterFactory.supports('FUSION_SD', 'webhook'), false);
  process.env.FUSION_INBOUND_V2 = 'true';
  assert.equal(fusionSdAdapter.capabilities.webhook, true);
  assert.equal(crmAdapterFactory.supports('FUSION_SD', 'webhook'), true);
  assert.equal(crmAdapterFactory.supports('FUSION_SD', 'getLead'), false);
  assert.equal(crmAdapterFactory.supports('ZOHO_CRM', 'webhook'), true);
});

// Review edge cases: Fusion may send a charset with its JSON content type; a
// request whose body is not JSON at all fails closed.
test('a signed webhook sent as application/json; charset=utf-8 is verified and applied', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost' }), { contentType: 'application/json; charset=utf-8' });
  assert.equal(result.status, 200);
  assert.equal(result.body.result.scenarioCode, 'Happy 2');
});

test('a webhook sent with a non-JSON content type is refused (401) and changes nothing', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost' }), { contentType: 'text/plain' });
  assert.equal(result.status, 401);
  assert.equal(h.oemWrites.length, 0);
  assert.equal(h.db.tables.webhook_events.length, 0);
});

// 17 Nov 2026: one save in Fusion can post two webhooks in the same second. The
// second used to lose the lead's lock and was held, so its status change was lost.
const outboundSyncClaimService = require('../services/integrations/outboundSyncClaimService');
const crmIntegrationService = require('../services/integrations/crmIntegrationService');

// The lead's lock reads as busy for the first `busyCalls` attempts (Infinity = never
// freed), then the real lock is used. Returns how many attempts were made.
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

test('a Fusion webhook that lands while the lead is locked waits and is applied, not held', async (t) => {
  const h = await buckby(t);
  crmIntegrationService._test.setDealerStudioClaimRetryDelays([5, 5, 5]);
  t.after(() => crmIntegrationService._test.setDealerStudioClaimRetryDelays([700, 1200, 1500]));
  const lock = lockBusyFor(t, 2); // busy twice, free on the third attempt
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost' }));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.result.scenarioCode, 'Happy 2');
  assert.equal(lock.attempts, 3);
  assert.deepEqual(h.oemWrites, [{ zohoLeadId: 'ZL1', fields: { Lead_Status: 'Lost Lead', Enquiry_Outcome: 'Lost' } }]);
  assert.equal(h.db.tables.integration_logs.filter((row) => row.error_message === 'CONCURRENT_UPDATE_IN_PROGRESS').length, 0);
});

test('a Fusion lock that is never freed still ends as a held webhook once the waits run out', async (t) => {
  const h = await buckby(t);
  crmIntegrationService._test.setDealerStudioClaimRetryDelays([5, 5]);
  t.after(() => crmIntegrationService._test.setDealerStudioClaimRetryDelays([700, 1200, 1500]));
  const lock = lockBusyFor(t, Infinity);
  await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost' }));
  assert.equal(lock.attempts, 3); // the first try plus the two waits
  assert.equal(h.oemWrites.length, 0);
  assert.equal(h.db.tables.integration_logs.filter((row) => row.error_message === 'CONCURRENT_UPDATE_IN_PROGRESS').length, 1);
});

test('a signed Fusion webhook with only corrected details edits the editable MG fields', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({
    status: undefined, contact: { firstName: 'Corrected', lastName: 'Person', areaCode: '3999', phone: '0400999888' },
  }));
  assert.equal(result.status, 200);
  assert.notEqual(result.body.result?.reason, 'NO_STATUS_IN_WEBHOOK');
  const written = Object.assign({}, ...h.oemWrites.map((w) => w.fields));
  assert.equal(written.First_Name, 'Corrected');
  assert.equal(written.Last_Name, 'Person');
  assert.equal(written.Postcode, '3999');
  assert.ok(!Object.values(written).includes('0400999888'), 'phone is not an editable field');
});

test('a Fusion email change is not taken by default (MG owns it); nothing is written', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({
    status: undefined, contact: { email: 'other@example.com' },
  }));
  assert.equal(result.status, 200);
  assert.equal(result.body.result.reason, 'NO_STATUS_IN_WEBHOOK');
  assert.equal(h.oemWrites.length, 0);
});

test('FUSION_INBOUND_EDIT_FIELDS=none keeps Fusion webhooks status-only', async (t) => {
  process.env.FUSION_INBOUND_EDIT_FIELDS = 'none';
  t.after(() => { delete process.env.FUSION_INBOUND_EDIT_FIELDS; });
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({
    status: undefined, contact: { firstName: 'Corrected' },
  }));
  assert.equal(result.status, 200);
  assert.equal(result.body.result.reason, 'NO_STATUS_IN_WEBHOOK');
  assert.equal(h.oemWrites.length, 0);
});

test('a status and corrected details in one webhook apply both', async (t) => {
  const h = await buckby(t);
  const result = await h.deliver(fixtures.inboundFlatWebhookPayload({ status: 'Lost', contact: { areaCode: '2000' } }));
  assert.equal(result.status, 200);
  const written = Object.assign({}, ...h.oemWrites.map((w) => w.fields));
  assert.equal(written.Lead_Status, 'Lost Lead');
  assert.equal(written.Postcode, '2000');
});

// --- test drives (PushedLead test_drive / activities, lead-api-mg-motors-openapi 3.yaml) ---

const oemCrmService = require('../services/zohoCrmService');
const { translateFusionWebhook, OUTCOME_TARGET } = require('../services/integrations/adapters/fusionSdInbound');
const { TEST_DRIVE_AT } = require('../services/integrations/adapters/testDriveDate');

test('translator: a completed test_drive is outcome Test Drive, dated by its end (else start)', () => {
  const out = translateFusionWebhook({ lead_id: 'L1', test_drive: { status: 'Completed', starts_at: '2026-11-20T02:00:00Z', ends_at: '2026-11-20T03:00:00Z' } });
  assert.equal(out.hasTestDrive, true);
  assert.equal(out.record[OUTCOME_TARGET], 'Test Drive');
  assert.equal(out.record[TEST_DRIVE_AT], '2026-11-20T03:00:00Z');
  assert.ok(out.syntheticMappings.some((m) => m.source_field === 'enquiry_outcome' && m.target_field === OUTCOME_TARGET));
});

test('translator: a booked or scheduled test drive changes nothing', () => {
  for (const status of ['Booked', 'Scheduled', 'Pending', '', null]) {
    const out = translateFusionWebhook({ lead_id: 'L1', test_drive: { status, starts_at: '2026-11-25T02:00:00Z' } });
    assert.equal(out.hasTestDrive, false, String(status));
    assert.equal(OUTCOME_TARGET in out.record, false, String(status));
  }
  const notDone = translateFusionWebhook({ lead_id: 'L1', activities: [{ kind: 'testdrive', completed: false, starts_at: '2026-11-25T02:00:00Z' }] });
  assert.equal(notDone.hasTestDrive, false);
});

test('translator: a completed testdrive activity counts; the latest completed drive dates it; other kinds do not', () => {
  const out = translateFusionWebhook({
    lead_id: 'L1',
    activities: [
      { kind: 'call', completed: true, starts_at: '2026-11-22T01:00:00Z' },
      { kind: 'testdrive', completed: true, starts_at: '2026-11-18T01:00:00Z' },
      { kind: 'testdrive', completed: true, starts_at: '2026-11-19T01:00:00Z', ends_at: '2026-11-19T02:00:00Z' },
    ],
  });
  assert.equal(out.record[OUTCOME_TARGET], 'Test Drive');
  assert.equal(out.record[TEST_DRIVE_AT], '2026-11-19T02:00:00Z');
});

test('a Fusion webhook with only a completed test drive sets Enquiry Outcome and the real Test Drive Date', async (t) => {
  const h = await buckby(t, { mgStatus: 'Not Contacted' });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  const result = await h.deliver({
    lead_id: fixtures.FUSION_TEST_LEAD_ID,
    dealer_id: fixtures.FUSION_TEST_DEALER_ID,
    pushed_at: '2026-11-22T00:00:00Z',
    // 14:00 AEDT on 20 Nov, though the webhook came two days later
    test_drive: { status: 'Completed', starts_at: '2026-11-20T02:00:00Z', ends_at: '2026-11-20T03:00:00Z' },
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(h.oemWrites.length, 1);
  assert.equal(h.oemWrites[0].fields.Enquiry_Outcome, 'Test Drive');
  assert.equal(h.oemWrites[0].fields.Test_Drive_Date, '2026-11-20');
  assert.equal(h.db.tables.leads[0].enquiry_outcome, 'Test Drive');
});

test('a re-sent completed test drive never moves a Retail Order back to Test Drive', async (t) => {
  const h = await buckby(t);
  h.db.tables.leads[0].enquiry_outcome = 'Retail Order';
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  await h.deliver({
    lead_id: fixtures.FUSION_TEST_LEAD_ID,
    dealer_id: fixtures.FUSION_TEST_DEALER_ID,
    test_drive: { status: 'Completed', ends_at: '2026-11-20T03:00:00Z' },
  });
  assert.deepEqual(h.oemWrites, []);
  assert.equal(h.db.tables.leads[0].enquiry_outcome, 'Retail Order');
});

test('a Fusion completed test drive moves a waiting lead to Contacted (MG, 25 Nov 2026)', async (t) => {
  for (const waiting of ['Not Contacted', 'Update Pending']) {
    const h = await buckby(t, { mgStatus: waiting });
    t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
    const result = await h.deliver({
      lead_id: fixtures.FUSION_TEST_LEAD_ID,
      dealer_id: fixtures.FUSION_TEST_DEALER_ID,
      test_drive: { status: 'Completed', ends_at: '2026-11-20T03:00:00Z' },
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(h.oemWrites[0].fields.Lead_Status, 'Contacted', waiting);
    assert.equal(h.oemWrites[0].fields.Enquiry_Outcome, 'Test Drive', waiting);
    assert.equal(h.db.tables.leads[0].lead_status, 'Contacted', waiting);
    t.mock.restoreAll();
  }
});

test('a Fusion completed test drive keeps a status MG has already progressed', async (t) => {
  const h = await buckby(t, { mgStatus: 'Follow-up 1' });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{}]);
  await h.deliver({
    lead_id: fixtures.FUSION_TEST_LEAD_ID,
    dealer_id: fixtures.FUSION_TEST_DEALER_ID,
    test_drive: { status: 'Completed', ends_at: '2026-11-20T03:00:00Z' },
  });
  assert.equal(Object.hasOwn(h.oemWrites[0].fields, 'Lead_Status'), false);
  assert.equal(h.db.tables.leads[0].lead_status, 'Follow-up 1');
});
