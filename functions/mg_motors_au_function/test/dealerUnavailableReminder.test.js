'use strict';

/**
 * Dealer Unavailable daily reminder (MG weekly meeting, 15 Dec 2026): every
 * enquiry still marked Dealer Unavailable is listed once a day, oldest first, with
 * whether the middleware still recovers it or someone has to act. Read-only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createInMemoryZcql } = require('./helpers/inMemoryZcql');
const integrationAlertService = require('../services/integrations/integrationAlertService');
const reminder = require('../services/integrations/dealerUnavailableReminderService');

const NOW = new Date('2026-12-15T01:00:00Z');

function db() {
  return createInMemoryZcql({
    leads: [
      // Delivery failed on bad credentials; the dealer later resumed with "skip queued".
      { crm_record_id: 'L1', customer_name: 'Sachin Modi', dealer_code: '275002', lead_status: 'Dealer Unavailable', sync_status: 'FAILED_CRITICAL', assigned_date: '2026-11-05 03:00:00' },
      // Still in the retry queue.
      { crm_record_id: 'L2', customer_name: 'Emma Rich', dealer_code: '302901', lead_status: 'Dealer Unavailable', sync_status: 'FAILED_CRITICAL', assigned_date: '2026-12-13 01:00:00' },
      // A dealer with no integration at all.
      { crm_record_id: 'L3', customer_name: 'No Crm', dealer_code: '999999', lead_status: 'Dealer Unavailable', sync_status: 'FAILED_CRITICAL', assigned_date: '2026-12-10 01:00:00' },
      // Not stuck: never listed.
      { crm_record_id: 'L4', customer_name: 'Fine Lead', dealer_code: '302901', lead_status: 'Contacted', sync_status: 'SYNCED', assigned_date: '2026-12-01 01:00:00' },
    ],
    dealers: [
      { dealer_code: '275002', dealer_name: 'Heartland MG' },
      { dealer_code: '302901', dealer_name: 'Other MG' },
    ],
    dealer_integrations: [
      { ROWID: '11', dealer_code: '275002', crm_type: 'DEALER_STUDIO', is_active: true, push_from_at: '2026-11-18 13:00:00', MODIFIEDTIME: '2026-11-18 13:00:00:000' },
      { ROWID: '12', dealer_code: '302901', crm_type: 'FUSION_SD', is_active: true, MODIFIEDTIME: '2026-12-01 00:00:00:000' },
    ],
    lead_integrations: [
      { zoho_lead_id: 'L1', integration_id: '11', dealer_code: '275002', sync_status: 'FAILED_CRITICAL', last_error: 'AUTHENTICATION_FAILED', retry_count: '96', failure_streak_started_at: '2026-11-05 03:00:00', MODIFIEDTIME: '2026-11-06 04:00:00:000' },
      { zoho_lead_id: 'L2', integration_id: '12', dealer_code: '302901', sync_status: 'FAILED_CRITICAL', last_error: 'EXTERNAL_CRM_ERROR', retry_count: '12', failure_streak_started_at: '2026-12-13 01:00:00', MODIFIEDTIME: '2026-12-15 00:45:00:000' },
    ],
  });
}

function captureEmail(t) {
  return t.mock.method(integrationAlertService, 'sendConfiguredEmail', async () => ({ sent: true, channel: 'TEST' }));
}

test('lists every Dealer Unavailable enquiry, oldest failure first, and says which need someone to act', async () => {
  const report = await reminder.buildDealerUnavailableReminder(db().app, NOW);

  assert.deepEqual(report.items.map((i) => i.leadId), ['L1', 'L3', 'L2']);
  const [l1, l3, l2] = report.items;

  assert.equal(l1.customerName, 'Sachin Modi');
  assert.equal(l1.dealerName, 'Heartland MG');
  assert.equal(l1.daysFailing, 39);
  assert.equal(l1.autoRecovering, false);
  assert.match(l1.nextStep, /skip the queued leads/, 'the skipped lead says why it is never retried');

  assert.equal(l3.autoRecovering, false);
  assert.match(l3.nextStep, /No CRM integration/);

  assert.equal(l2.autoRecovering, true);
  assert.match(l2.nextStep, /retried automatically/);

  assert.equal(report.needsAction.length, 2);
  assert.equal(report.dealers, 3);
});

test('an auth failure with unchanged credentials says retries are paused', () => {
  const state = reminder.recoveryState(
    { crm_record_id: 'X', CREATEDTIME: '2026-12-01 00:00:00:000' },
    { sync_status: 'FAILED_CRITICAL', last_error: 'AUTHENTICATION_FAILED', MODIFIEDTIME: '2026-12-10 00:00:00:000' },
    { crm_type: 'FUSION_SD', is_active: true, MODIFIEDTIME: '2026-12-01 00:00:00:000' },
  );
  assert.equal(state.auto, false);
  assert.match(state.text, /credentials were rejected/);
});

test('sends one email naming the stuck enquiries; nothing is written', async (t) => {
  const send = captureEmail(t);
  const store = db();
  const before = JSON.stringify(store.tables);

  const result = await reminder.sendDealerUnavailableReminder(store.app, { now: NOW });

  assert.equal(result.stuck, 3);
  assert.equal(result.needsAction, 2);
  assert.equal(send.mock.callCount(), 1);
  const email = send.mock.calls[0].arguments[1];
  assert.match(email.subject, /^\[REMINDER\] 3 enquiries still Dealer Unavailable/);
  assert.match(email.content, /Sachin Modi \(L1\)/);
  assert.match(email.content, /ACTION NEEDED/);
  assert.match(email.html, /Heartland MG/);
  assert.equal(email.recipientEnv, 'DAILY_ERROR_REPORT_TO_EMAILS');
  assert.equal(JSON.stringify(store.tables), before, 'read-only');
});

test('its own recipient list wins when set', async (t) => {
  const send = captureEmail(t);
  process.env.DEALER_UNAVAILABLE_REMINDER_TO_EMAILS = 'mg@example.com';
  t.after(() => { delete process.env.DEALER_UNAVAILABLE_REMINDER_TO_EMAILS; });
  await reminder.sendDealerUnavailableReminder(db().app, { now: NOW });
  assert.equal(send.mock.calls[0].arguments[1].recipientEnv, 'DEALER_UNAVAILABLE_REMINDER_TO_EMAILS');
});

test('no email when nothing is stuck, on a dry run, or when switched off', async (t) => {
  const send = captureEmail(t);

  const empty = createInMemoryZcql({ leads: [], dealers: [], dealer_integrations: [], lead_integrations: [] });
  assert.equal((await reminder.sendDealerUnavailableReminder(empty.app, { now: NOW })).email.reason, 'NOTHING_STUCK');

  const dry = await reminder.sendDealerUnavailableReminder(db().app, { now: NOW, dryRun: true });
  assert.equal(dry.email.reason, 'DRY_RUN');
  assert.equal(dry.stuck, 3);

  process.env.DEALER_UNAVAILABLE_REMINDER = 'false';
  t.after(() => { delete process.env.DEALER_UNAVAILABLE_REMINDER; });
  assert.deepEqual(await reminder.sendDealerUnavailableReminder(db().app, { now: NOW }), { skipped: true, reason: 'DISABLED' });

  assert.equal(send.mock.callCount(), 0);
});
