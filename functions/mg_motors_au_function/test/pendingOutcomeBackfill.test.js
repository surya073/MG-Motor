'use strict';

process.env.ZOHO_CLIENT_ID = process.env.ZOHO_CLIENT_ID || 'test-client-id';
process.env.ZOHO_CLIENT_SECRET = process.env.ZOHO_CLIENT_SECRET || 'test-client-secret';
process.env.ZOHO_REFRESH_TOKEN = process.env.ZOHO_REFRESH_TOKEN || 'test-refresh-token';
process.env.ZOHO_API_DOMAIN = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.com.au';
process.env.ZOHO_ACCOUNTS_DOMAIN = process.env.ZOHO_ACCOUNTS_DOMAIN || 'https://accounts.zoho.com.au';

// MG, 1 Dec 2026: delivered leads with no Enquiry Outcome get "Outcome Pending"
// (stored value "No Outcome") from a one-off backfill, re-checked live in MG.

const test = require('node:test');
const assert = require('node:assert/strict');

const oemCrmService = require('../services/zohoCrmService');
const { backfillPendingOutcome } = require('../services/integrations/pendingOutcomeBackfillService');

// leads rows: delivered ones carry a dealer_crm_record_id.
function fakeApp(rows) {
  const queries = [];
  const updates = [];
  return {
    queries,
    updates,
    rows,
    zcql: () => ({
      executeZCQLQuery: async (sql) => {
        queries.push(sql);
        const after = Number(/ROWID > (\d+)/.exec(sql)[1]);
        const limit = Number(/LIMIT 0, (\d+)/.exec(sql)[1]);
        return rows
          .filter((row) => Number(row.ROWID) > after && row.dealer_crm_record_id)
          .sort((a, b) => Number(a.ROWID) - Number(b.ROWID))
          .slice(0, limit)
          .map((row) => ({ leads: { ...row } }));
      },
    }),
    datastore: () => ({
      table: () => ({
        updateRow: async (fields) => {
          updates.push(fields);
          const row = rows.find((r) => String(r.ROWID) === String(fields.ROWID));
          Object.assign(row, fields);
          return row;
        },
      }),
    }),
  };
}

function mockMg(t, liveOutcomes) {
  const writes = [];
  const reads = [];
  t.mock.method(oemCrmService, 'fetchOemLeadsByIds', async (ids) => {
    reads.push(ids);
    return ids.filter((id) => Object.hasOwn(liveOutcomes, id)).map((id) => ({ id, Enquiry_Outcome: liveOutcomes[id] }));
  });
  t.mock.method(oemCrmService, 'updateOemLead', async (id, fields) => { writes.push({ id, fields }); });
  return { writes, reads };
}

const ROWS = () => [
  { ROWID: '1', crm_record_id: 'Z1', dealer_code: 'D1', dealer_crm_record_id: 'X1', enquiry_outcome: '' },
  { ROWID: '2', crm_record_id: 'Z2', dealer_code: 'D1', dealer_crm_record_id: 'X2', enquiry_outcome: '-None-' },
  { ROWID: '3', crm_record_id: 'Z3', dealer_code: 'D2', dealer_crm_record_id: 'X3', enquiry_outcome: 'Test Drive' },
  { ROWID: '4', crm_record_id: 'Z4', dealer_code: 'D2', dealer_crm_record_id: 'X4', enquiry_outcome: '(required)' },
  { ROWID: '5', crm_record_id: 'Z5', dealer_code: 'D2', dealer_crm_record_id: '', enquiry_outcome: '' }, // never delivered
  { ROWID: '6', crm_record_id: 'Z6', dealer_code: 'D3', dealer_crm_record_id: 'X6', enquiry_outcome: '' },
];

test('sets Outcome Pending on delivered leads with no outcome, and mirrors it locally', async (t) => {
  const app = fakeApp(ROWS());
  const mg = mockMg(t, { Z1: null, Z2: '-None-', Z4: '(required)', Z6: '' });
  const result = await backfillPendingOutcome(app, { limit: 50 });

  assert.deepEqual(mg.writes.map((w) => w.id), ['Z1', 'Z2', 'Z4', 'Z6']);
  mg.writes.forEach((w) => assert.deepEqual(w.fields, { Enquiry_Outcome: 'No Outcome' }));
  assert.deepEqual(app.updates.map((u) => u.ROWID), ['1', '2', '4', '6']);
  app.updates.forEach((u) => assert.deepEqual(Object.keys(u).sort(), ['ROWID', 'enquiry_outcome']));
  assert.equal(result.updated, 4);
  assert.equal(result.alreadySet, 1); // row 3, Test Drive
  assert.equal(result.scanned, 5); // row 5 was never delivered
  assert.equal(result.done, true);
  assert.deepEqual(mg.reads, [['Z1', 'Z2', 'Z4', 'Z6']], 'one MG read per page, only for leads with no local outcome');
});

test('an outcome set in MG since the last sync is never replaced', async (t) => {
  const app = fakeApp(ROWS());
  const mg = mockMg(t, { Z1: 'Lost', Z2: 'Purchase', Z4: 'No Outcome', Z6: '' });
  const result = await backfillPendingOutcome(app, { limit: 50 });

  assert.deepEqual(mg.writes.map((w) => w.id), ['Z6']);
  assert.equal(result.updated, 1);
  assert.equal(result.alreadySet, 4);
});

test('a lead MG no longer returns is counted, not written', async (t) => {
  const app = fakeApp(ROWS());
  const mg = mockMg(t, { Z2: '' });
  const result = await backfillPendingOutcome(app, { limit: 50 });

  assert.deepEqual(mg.writes.map((w) => w.id), ['Z2']);
  assert.equal(result.notInMg, 3);
});

test('dry run writes nothing anywhere', async (t) => {
  const app = fakeApp(ROWS());
  const mg = mockMg(t, { Z1: '', Z2: '', Z4: '', Z6: '' });
  const result = await backfillPendingOutcome(app, { dryRun: true, limit: 50 });

  assert.equal(result.updated, 4);
  assert.equal(result.dryRun, true);
  assert.equal(mg.writes.length, 0);
  assert.equal(app.updates.length, 0);
});

test('pages by ROWID until done, and a second run writes nothing new', async (t) => {
  const app = fakeApp(ROWS());
  const mg = mockMg(t, { Z1: '', Z2: '', Z4: '', Z6: '' });

  const first = await backfillPendingOutcome(app, { limit: 2 });
  assert.equal(first.done, false);
  assert.equal(first.nextAfterRowId, '2');
  const second = await backfillPendingOutcome(app, { limit: 2, afterRowId: first.nextAfterRowId });
  assert.equal(second.nextAfterRowId, '4');
  const third = await backfillPendingOutcome(app, { limit: 2, afterRowId: second.nextAfterRowId });
  assert.equal(third.done, true);
  assert.deepEqual(mg.writes.map((w) => w.id), ['Z1', 'Z2', 'Z4', 'Z6']);

  const again = await backfillPendingOutcome(app, { limit: 50 });
  assert.equal(again.updated, 0, 'the local mirror now holds the outcome');
  assert.equal(mg.writes.length, 4);
});

test('a failed MG write is reported and does not touch the local row', async (t) => {
  const app = fakeApp(ROWS());
  mockMg(t, { Z1: '', Z2: '', Z4: '', Z6: '' });
  t.mock.method(oemCrmService, 'updateOemLead', async (id) => { if (id === 'Z2') throw new Error('INVALID_DATA'); });
  const result = await backfillPendingOutcome(app, { limit: 50 });

  assert.equal(result.failed, 1);
  assert.equal(result.failures[0].crmRecordId, 'Z2');
  assert.equal(app.updates.some((u) => u.ROWID === '2'), false);
  assert.equal(result.updated, 3);
});

test('dealerCodes limits the run to those dealers', async (t) => {
  const app = fakeApp(ROWS());
  mockMg(t, {});
  await backfillPendingOutcome(app, { dealerCodes: ['D1', " D'2 "] });
  assert.match(app.queries[0], /dealer_code IN \('D1','D''2'\)/);
});
