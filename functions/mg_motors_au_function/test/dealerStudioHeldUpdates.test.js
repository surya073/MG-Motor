'use strict';

// A Dealer Studio update that loses the lead's lock (Unhappy 4,
// CONCURRENT_UPDATE_IN_PROGRESS) is kept and replayed: Dealer Studio never sends a
// post again and cannot be read back (lead MGENQ88899, 23 Dec 2026).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const crmIntegrationService = require('../services/integrations/crmIntegrationService');
const inboundReplayScheduler = require('../services/integrations/inboundReplayScheduler');
const outboundSyncClaimService = require('../services/integrations/outboundSyncClaimService');
const oemCrmService = require('../services/zohoCrmService');
const { supersedes } = require('../services/integrations/dealerStudioHeldUpdates');
const { _resetForTests } = require('../services/integrations/sweepOverlapGuard');
const { FIELD_PRESET, INBOUND_STATUS_PRESET } = require('../services/integrations/adapters/dealerStudioMappings');
const { projectParts } = require('../utils/projectTime');
const { setupOutbound, withEnv } = require('./helpers/outboundHarness');

const DS_LEAD_ID = '100001';
const { setDealerStudioClaimRetryDelays } = crmIntegrationService._test;

function setup(t, { env = {}, delays = [1, 1, 1] } = {}) {
  _resetForTests();
  inboundReplayScheduler._test.resetIdleMemo();
  withEnv(t, {
    INTEGRATION_CREDENTIALS_KEY: crypto.randomBytes(32).toString('base64'),
    DEALER_STUDIO_ACTIVITY_FOLLOWUP: 'true', INBOUND_EVENT_STORE: undefined,
    DEALER_STUDIO_HELD_UPDATE_STORE: undefined, ...env,
  });
  setDealerStudioClaimRetryDelays(delays);
  t.after(() => setDealerStudioClaimRetryDelays([700, 1200, 1500]));
  const h = setupOutbound(t, {
    integration: { crm_type: 'DEALER_STUDIO', base_url: 'https://8.8.8.8', create_lead_endpoint: '/api/v1/leads', inbound_enabled: true, webhook_enabled: true },
    mapping: { external_crm_lead_id: DS_LEAD_ID },
  });
  h.db.tables.integration_field_mappings.splice(0, Infinity, ...FIELD_PRESET.map((row) => ({ integration_id: '1000', ...row })));
  h.db.tables.integration_status_mappings.splice(0, Infinity, ...INBOUND_STATUS_PRESET.map(({ dealer_status, mg_status }) => ({
    integration_id: '1000', source_status: dealer_status, target_status: mg_status, direction: 'EXTERNAL_TO_ZOHO',
  })));
  Object.assign(h.db.tables, { notifications: [], lead_activities: [], webhook_events: [] });
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async () => [{ Lead_Status: 'Not Contacted' }]);
  // The lead's lock: busy while h.busy(updateAttempt) says so.
  h.busy = () => false;
  const real = outboundSyncClaimService.withOutboundSyncClaim;
  t.mock.method(outboundSyncClaimService, 'withOutboundSyncClaim', async (...args) => (
    h.busy(args[3]) ? { skipped: true, reason: 'CONCURRENT_SYNC_IN_PROGRESS' } : real(...args)));
  h.receive = (payload) => crmIntegrationService.processInboundWebhook(h.db.app, h.integration, payload, oemCrmService);
  h.sweep = () => { _resetForTests(); inboundReplayScheduler._test.resetIdleMemo(); return inboundReplayScheduler.runInboundReplaySweep(h.db.app); };
  h.holds = () => h.logs().filter((log) => log.error_message?.startsWith('CONCURRENT_UPDATE_IN_PROGRESS'));
  h.age = () => h.holds().forEach((log) => { log.CREATEDTIME = '2026-12-01 09:04:30:000'; log.MODIFIEDTIME = log.CREATEDTIME; });
  h.status = () => h.db.tables.leads[0].lead_status;
  h.stored = () => h.db.tables.webhook_events;
  return h;
}

const post = (statusType, at, extra = {}) => ({
  id: 1000001, status_type: statusType, updated_at: at,
  leads: [{ id: DS_LEAD_ID, provider: { id: 'ENQ-1', name: 'MG Leads Exchange' } }], ...extra,
});
const EARLY = '2026-12-22T22:04:26.000Z';
const LATE = '2026-12-22T22:04:28.000Z';

test('a held update is stored encrypted, replayed by the sweep, and its Unhappy 4 closed', async (t) => {
  const h = setup(t);
  h.busy = () => true;
  const result = await h.receive(post('working', EARLY));
  assert.equal(result.held, true);
  assert.equal(h.holds().length, 1);
  assert.match(h.holds()[0].happy_unhappy_path_message, /queued for automatic retry/);
  assert.equal(h.stored().length, 1);
  assert.equal(h.stored()[0].external_lead_id, DS_LEAD_ID);
  assert.doesNotMatch(h.stored()[0].payload_encrypted, /working/);

  h.busy = () => false;
  h.age();
  assert.equal((await h.sweep()).recovered, 1);
  assert.equal(h.status(), 'Contacted');
  assert.equal(h.holds()[0].status, 'RECOVERED');
  assert.equal(h.stored()[0].processing_status, 'SUCCESS');
});

test('MGENQ88899: a waiting update that a newer post replaces raises no Unhappy 4', async (t) => {
  const h = setup(t, { delays: [40, 40, 40] });
  let first = null;
  h.busy = (ref) => { first = first || ref; return ref === first; };
  const waiting = h.receive(post('new', EARLY));
  while (h.stored().length === 0) await new Promise((r) => setTimeout(r, 1));
  await h.receive(post('working', LATE));
  const result = await waiting;
  assert.equal(result.reason, 'SUPERSEDED_BY_LATER_UPDATE');
  assert.equal(h.holds().length, 0);
  assert.equal(h.status(), 'Contacted');
});

test('a held old status is never replayed over a newer one', async (t) => {
  const h = setup(t);
  h.busy = () => true;
  await h.receive(post('working', EARLY));
  h.busy = () => false;
  await h.receive(post('lost', LATE));
  assert.equal(h.status(), 'Lost Lead');
  const writes = h.oemWrites.length;
  h.age();
  assert.equal((await h.sweep()).recovered, 1);
  assert.equal(h.status(), 'Lost Lead');
  assert.equal(h.oemWrites.length, writes);
  assert.equal(h.holds()[0].status, 'RECOVERED');
});

test('two held updates: only the newer status reaches MG', async (t) => {
  const h = setup(t);
  h.busy = () => true;
  await h.receive(post('working', EARLY));
  await h.receive(post('lost', LATE));
  h.busy = () => false;
  h.age();
  await h.sweep();
  assert.equal(h.status(), 'Lost Lead');
  assert.ok(!h.oemWrites.some(({ fields }) => fields.Lead_Status === 'Contacted'));
  assert.ok(h.stored().every((row) => row.processing_status === 'SUCCESS'));
});

test('a newer post without the held one\'s fields does not replace it', () => {
  const held = { at: EARLY, record: { status: 'working', enquiry_outcome: 'Test Drive' } };
  assert.equal(supersedes({ at: LATE, record: { status: 'working' } }, held), false);
  assert.equal(supersedes({ at: LATE, record: { status: 'lost', enquiry_outcome: 'Test Drive' } }, held), true);
  assert.equal(supersedes({ at: EARLY, record: held.record }, { ...held, at: LATE }), false);
  assert.equal(supersedes({ at: 'x', record: held.record }, held), false);
});

test('an update that waits briefly and then applies leaves nothing to replay', async (t) => {
  const h = setup(t);
  let calls = 0;
  h.busy = () => { calls += 1; return calls === 1; };
  await h.receive(post('working', EARLY));
  assert.equal(h.status(), 'Contacted');
  assert.equal(h.holds().length, 0);
  assert.deepEqual(h.stored().map((row) => row.processing_status), ['SUCCESS']);
});

function legacyHold(h, laterChange) {
  h.logs().push({ integration_id: '1000', dealer_code: 'AU999', external_lead_id: DS_LEAD_ID, zoho_lead_id: 'ZL1',
    direction: 'EXTERNAL_CRM_TO_ZOHO', happy_unhappy_path_name: 'Unhappy 4', status: 'FAILED', error_message: 'CONCURRENT_UPDATE_IN_PROGRESS' });
  if (laterChange) {
    h.logs().push({ integration_id: '1000', external_lead_id: DS_LEAD_ID, direction: 'EXTERNAL_CRM_TO_ZOHO', status: 'SUCCESS',
      CREATEDTIME: '2026-12-01 11:57:12:000', field_changes: JSON.stringify([{ field: 'lead_status', to: 'Contacted' }]) });
  }
  h.age();
}

test('a hold from before copies were stored closes once a later dealer status was applied', async (t) => {
  const h = setup(t);
  legacyHold(h, true);
  assert.equal((await h.sweep()).recovered, 1);
  assert.equal(h.holds()[0].status, 'RECOVERED');
  assert.equal(h.oemWrites.length, 0);
});

test('without a later status such a hold stays open for a person to check', async (t) => {
  const h = setup(t);
  legacyHold(h, false);
  assert.equal((await h.sweep()).recovered, 0);
  assert.equal(h.holds()[0].status, 'FAILED');
});

test('switched off, nothing is stored and the log does not promise a retry', async (t) => {
  const h = setup(t, { env: { DEALER_STUDIO_HELD_UPDATE_STORE: 'false' } });
  h.busy = () => true;
  await h.receive(post('working', EARLY));
  assert.equal(h.stored().length, 0);
  assert.match(h.holds()[0].happy_unhappy_path_message, /not retried automatically/);
});

test('a store that fails still records the hold, without promising a retry', async (t) => {
  const h = setup(t, { env: { INTEGRATION_CREDENTIALS_KEY: undefined } });
  h.busy = () => true;
  assert.equal((await h.receive(post('working', EARLY))).held, true);
  assert.match(h.holds()[0].happy_unhappy_path_message, /not retried automatically/);
});

// A system-column time (project wall clock) for an instant.
const wall = (ms) => {
  const p = projectParts(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}:${two(p.second)}:000`;
};
const conflicts = (h) => h.logs().filter((log) => log.error_message === 'OWNERSHIP_CONFLICT');
// The dealer's mobile differs from MG's, and nothing else does.
const contactPost = (at) => post('new', at, { contact: { mobile: '0499999604' } });

test('MGENQ88936: a refused contact field alone is not kept for replay', async (t) => {
  const h = setup(t);
  h.db.tables.leads[0].lead_status = 'Not Contacted';
  await h.receive(contactPost(EARLY));
  assert.equal(conflicts(h).length, 1);
  assert.equal(h.stored().filter((row) => row.processing_status === 'PENDING').length, 0);
});

test('MGENQ88936: replaying a held refused contact field closes its Unhappy 4 and adds no second Unhappy 6', async (t) => {
  const h = setup(t);
  h.db.tables.leads[0].lead_status = 'Not Contacted';
  await h.receive(contactPost(EARLY));
  h.busy = () => true;
  await h.receive(contactPost(LATE));
  h.busy = () => false;
  h.age();
  assert.equal((await h.sweep()).recovered, 1);
  assert.equal(h.holds()[0].status, 'RECOVERED');
  assert.equal(conflicts(h).length, 1);
  assert.ok(h.stored().every((row) => row.processing_status === 'SUCCESS'));
});

test('a refused contact field first seen on replay is still recorded once', async (t) => {
  const h = setup(t);
  h.db.tables.leads[0].lead_status = 'Not Contacted';
  h.busy = () => true;
  await h.receive(contactPost(EARLY));
  h.busy = () => false;
  h.age();
  await h.sweep();
  assert.equal(conflicts(h).length, 1);
});

test('holds with no stored copy use no replay budget and are rechecked only after hours', async (t) => {
  const h = setup(t);
  legacyHold(h, false);
  const first = await h.sweep();
  assert.equal(first.attempted, 0);
  assert.equal(first.noStoredCopy, 1);
  const hold = h.holds()[0];
  assert.match(hold.error_message, / \| no stored copy$/);
  hold.MODIFIEDTIME = wall(Date.now() - 2 * 3600000);
  assert.equal((await h.sweep()).backedOff, 1);
  hold.MODIFIEDTIME = wall(Date.now() - 7 * 3600000);
  assert.equal((await h.sweep()).noStoredCopy, 1);
  assert.equal(hold.error_message.split('no stored copy').length, 2);
});

test('a new stored hold is replayed at once even when an older hold of the lead has no copy', async (t) => {
  const h = setup(t);
  legacyHold(h, false);
  await h.sweep();
  const old = h.holds()[0];
  old.MODIFIEDTIME = wall(Date.now() - 2 * 3600000);
  h.busy = () => true;
  await h.receive(post('working', EARLY));
  h.busy = () => false;
  h.holds()[1].CREATEDTIME = wall(Date.now() - 600000);
  assert.equal((await h.sweep()).recovered, 1);
  assert.equal(h.status(), 'Contacted');
  assert.ok(h.holds().every((log) => log.status === 'RECOVERED'));
});
