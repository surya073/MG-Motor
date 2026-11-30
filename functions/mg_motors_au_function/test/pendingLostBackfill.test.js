'use strict';

process.env.ZOHO_CLIENT_ID = process.env.ZOHO_CLIENT_ID || 'test-client-id';
process.env.ZOHO_CLIENT_SECRET = process.env.ZOHO_CLIENT_SECRET || 'test-client-secret';
process.env.ZOHO_REFRESH_TOKEN = process.env.ZOHO_REFRESH_TOKEN || 'test-refresh-token';
process.env.ZOHO_API_DOMAIN = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.com.au';
process.env.ZOHO_ACCOUNTS_DOMAIN = process.env.ZOHO_ACCOUNTS_DOMAIN || 'https://accounts.zoho.com.au';

// Fusion pendingLost webhooks held as unmapped before pendingLost meant Lost
// (30 Nov 2026) are applied by the one-off backfill.

const test = require('node:test');
const assert = require('node:assert/strict');

const fixtures = require('./helpers/fusionFixtures');
const { setupOutbound } = require('./helpers/outboundHarness');
const { FIELD_PRESET, STATUS_PRESET } = require('./helpers/fusionPresets');
const oemCrmService = require('../services/zohoCrmService');
const { backfillFusionPendingLost } = require('../services/integrations/pendingLostBackfillService');

const HELD = (extra = {}) => ({
  integration_id: '1000', dealer_code: 'AU999', zoho_lead_id: 'ZL1',
  external_lead_id: fixtures.FUSION_TEST_LEAD_ID, direction: 'EXTERNAL_CRM_TO_ZOHO', operation: 'UPDATE_LEAD',
  status: 'FAILED', happy_unhappy_path_name: 'Unhappy 4',
  error_message: 'STATUS_MAPPING_NOT_FOUND: dealer sent "pendingLost"', CREATEDTIME: '2026-11-23 15:23:04:294', ...extra,
});

function harness(t, { mgStatus = 'Not Contacted', liveStatus = mgStatus, leadDealer = 'AU999' } = {}) {
  const before = process.env.FUSION_INBOUND_V2;
  process.env.FUSION_INBOUND_V2 = 'true';
  t.after(() => { if (before === undefined) delete process.env.FUSION_INBOUND_V2; else process.env.FUSION_INBOUND_V2 = before; });
  const h = setupOutbound(t, { lead: { lead_status: mgStatus, dealer_code: leadDealer, enquiry_outcome: 'Outcome Pending', ROWID: '1000' } });
  h.db.tables.integration_field_mappings.splice(0, Infinity, ...FIELD_PRESET);
  // A dealer map without the pendingLost row: the code alias must carry it.
  h.db.tables.integration_status_mappings.splice(0, Infinity, ...STATUS_PRESET.filter((r) => r.source_status !== 'pendingLost'));
  h.db.tables.notifications = [];
  // In-memory ROWIDs are positional: these are rows 1000, 1001 and 1002.
  h.db.tables.integration_logs.push(HELD(), HELD({ CREATEDTIME: '2026-11-24 10:00:00:000' }),
    HELD({ error_message: 'STATUS_MAPPING_NOT_FOUND: dealer sent "Test Drive Booked"' }));
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async (ids) => ids.map((id) => ({ id, Lead_Status: liveStatus })));
  return h;
}
const held = (h) => Object.fromEntries(h.logs().slice(0, 3).map((l, i) => [1000 + i, l.status]));

test('a waiting lead becomes Lost Lead with outcome Lost; its held pendingLost rows are closed', async (t) => {
  const h = harness(t);
  const result = await backfillFusionPendingLost(h.db.app);
  assert.equal(result.candidates, 1);
  assert.deepEqual(result.updated.map((u) => [u.zohoLeadId, u.from, u.to, u.heldEvents]), [['ZL1', 'Not Contacted', 'Lost Lead', 2]]);
  // First Action Date and Closed Date are stamped as for a live Fusion Lost.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date());
  assert.deepEqual(h.oemWrites, [{ zohoLeadId: 'ZL1', fields: {
    Lead_Status: 'Lost Lead', Enquiry_Outcome: 'Lost', First_Action_Date: today, Sold_Date: today,
  } }]);
  assert.equal(h.db.tables.leads[0].lead_status, 'Lost Lead');
  assert.deepEqual(held(h), { 1000: 'RECOVERED', 1001: 'RECOVERED', 1002: 'FAILED' }, 'another unmapped status stays held');

  const again = await backfillFusionPendingLost(h.db.app);
  assert.equal(again.candidates, 0, 'idempotent');
  assert.equal(h.oemWrites.length, 1);
});

test('dry run reports and writes nothing', async (t) => {
  const h = harness(t);
  const result = await backfillFusionPendingLost(h.db.app, { dryRun: true });
  assert.deepEqual(result.updated.map((u) => u.to), ['Lost Lead']);
  assert.equal(h.oemWrites.length, 0);
  assert.equal(h.db.tables.leads[0].lead_status, 'Not Contacted');
  assert.deepEqual(held(h), { 1000: 'FAILED', 1001: 'FAILED', 1002: 'FAILED' });
});

for (const [name, opts, reason] of [
  ['MG already has it Lost', { mgStatus: 'Lost Lead' }, 'MG_STATUS_ALREADY_PROGRESSED'],
  ['MG progressed it live since the mirror', { liveStatus: 'Contacted' }, 'MG_STATUS_ALREADY_PROGRESSED'],
  ['the lead now belongs to another dealer', { leadDealer: 'AU111' }, 'LEAD_REASSIGNED'],
]) {
  test(`${name}: not written, held rows retired`, async (t) => {
    const h = harness(t, opts);
    const result = await backfillFusionPendingLost(h.db.app);
    assert.deepEqual(result.skipped.map((s) => s.reason), [reason]);
    assert.equal(h.oemWrites.length, 0);
    assert.deepEqual(held(h), { 1000: 'EXPIRED', 1001: 'EXPIRED', 1002: 'FAILED' });
  });
}
