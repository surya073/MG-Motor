'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inviteUser, listUsers } = require('../services/adminUserService');

const SUPER_ADMIN = '818000000022006';
const ADMIN = '818000000018018';
const VIEW_USER = '818000000018014';
const DEALER = '818000000018020';

function buildApp({ rows = [], catalystUsers = [] } = {}) {
  const calls = { registerUser: [], insertRow: [] };
  let nextRowId = 1000;
  const app = {
    zcql: () => ({ executeZCQLQuery: async () => [] }),
    datastore: () => ({
      table: () => ({
        getPagedRows: async () => ({ data: rows, more_records: false }),
        insertRow: async (row) => {
          calls.insertRow.push(row);
          return { ROWID: String(nextRowId++), ...row };
        },
        updateRow: async (row) => row,
      }),
    }),
    userManagement: () => ({
      getAllUsers: async () => catalystUsers,
      registerUser: async (_cfg, details) => {
        calls.registerUser.push(details);
        return { user_details: { user_id: '777' } };
      },
    }),
  };
  return { app, calls };
}

test('inviteUser: the chosen role is used for the Catalyst account and the mapping row', async () => {
  const { app, calls } = buildApp();
  await inviteUser(app, { email: 'viewer@example.com', name: 'Viewer', role_id: VIEW_USER });
  assert.equal(calls.registerUser[0].role_id, VIEW_USER);
  assert.equal(calls.insertRow[0].role_id, VIEW_USER);
});

test('inviteUser: no role given defaults to Admin', async () => {
  const { app, calls } = buildApp();
  await inviteUser(app, { email: 'admin@example.com' });
  assert.equal(calls.registerUser[0].role_id, ADMIN);
});

test('inviteUser: a role this screen cannot assign is rejected before any account is created', async () => {
  const { app, calls } = buildApp();
  await assert.rejects(() => inviteUser(app, { email: 'x@example.com', role_id: DEALER }), /Role must be/);
  assert.equal(calls.registerUser.length, 0);
});

test('listUsers: Catalyst admin accounts with no mapping row are backfilled and listed; dealers are not', async () => {
  const { app, calls } = buildApp({
    rows: [{ ROWID: '1', catalyst_user_id: '10', admin_email: 'mapped@example.com', invite_status: 'Active', role_id: ADMIN }],
    catalystUsers: [
      { user_id: '10', email_id: 'mapped@example.com', is_confirmed: true, role_details: { role_id: ADMIN } },
      { user_id: '20', email_id: 'console@example.com', first_name: 'Con', last_name: 'Sole', is_confirmed: true, role_details: { role_id: SUPER_ADMIN } },
      { user_id: '30', email_id: 'dealer@example.com', is_confirmed: true, role_details: { role_id: DEALER } },
    ],
  });

  const users = await listUsers(app);

  assert.equal(calls.insertRow.length, 1);
  assert.equal(calls.insertRow[0].admin_email, 'console@example.com');
  assert.equal(calls.insertRow[0].role_id, SUPER_ADMIN);
  assert.equal(calls.insertRow[0].invite_status, 'Active');
  assert.deepEqual(users.map((u) => u.admin_email).sort(), ['console@example.com', 'mapped@example.com']);
});
