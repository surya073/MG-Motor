'use strict';

/**
 * Email-notification adapter foundation (shadow mode). The notification format
 * below is a MADE-UP "ExampleCRM" email: no DealerSocket, AutoGate or Voyager
 * format is assumed anywhere. These tests prove the engine (read, match, judge,
 * never write); a real CRM gets its own template from a real sample.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const { createInMemoryZcql } = require('./helpers/inMemoryZcql');
const { normaliseEmail, htmlToText } = require('../services/integrations/emailNotifications/emailMessage');
const { parseEmail, parseEventTime } = require('../services/integrations/emailNotifications/emailTemplateParser');
const { matchLead, australianMobile } = require('../services/integrations/emailNotifications/emailLeadMatcher');
const { processInboundEmail } = require('../services/integrations/emailNotifications/emailNotificationService');
const { TEMPLATES, templateFor } = require('../services/integrations/emailNotifications/emailTemplates');

const TEMPLATE = {
  name: 'examplecrm-status-alert',
  match: { fromDomains: ['examplecrm.test'], subjectPattern: '^Lead update' },
  fields: {
    reference: 'Reference:\\s*(\\S+)',
    email: 'Email:\\s*(\\S+@\\S+)',
    mobile: 'Mobile:\\s*([+\\d ]{9,})',
    status: 'Status:\\s*(.+)',
    outcome: 'Outcome:\\s*(.+)',
    eventTime: 'Updated:\\s*(.+)',
    marketingOptIn: 'Marketing:\\s*(.+)',
  },
  statusMap: { 'Contacted': 'Contacted', 'Not Contacted': 'Not Contacted', 'Appointment Set': 'Follow-up 1' },
  outcomeMap: { 'Test Drive Completed': 'Test Drive', 'Sold': 'Purchase', 'Lost': 'Lost' },
  eventTimeFormat: 'DMY',
  timeZone: 'Australia/Sydney',
};

function email(body, { subject = 'Lead update: Jane Citizen', from = 'alerts@examplecrm.test', messageId = '<m1@examplecrm.test>' } = {}) {
  return { MessageID: messageId, From: `ExampleCRM <${from}>`, To: 'leads@inbox.test', Subject: subject, Date: 'Wed, 18 Nov 2026 03:31:00 +0000', TextBody: body };
}

function db() {
  return createInMemoryZcql({
    leads: [
      { crm_record_id: '44707000061664004', enquiry_id: 'MGENQ81997', customer_name: 'Jane Citizen', dealer_code: '700001', lead_status: 'Not Contacted', enquiry_outcome: 'Outcome Pending', email_address: 'jane@example.com', mobile_number: '0412 345 678', receive_marketing_updates: false, last_status_update: '2026-11-17 00:00:00' },
      { crm_record_id: '44707000061664005', enquiry_id: 'MGENQ81998', customer_name: 'Sam Twin', dealer_code: '700001', lead_status: 'Not Contacted', email_address: 'twin@example.com', mobile_number: '0499 000 111' },
      { crm_record_id: '44707000061664006', enquiry_id: 'MGENQ81999', customer_name: 'Sam Twin', dealer_code: '700001', lead_status: 'Not Contacted', email_address: 'twin@example.com', mobile_number: '0499 000 222' },
      // Same customer at ANOTHER dealer: never matched from 700001's inbox.
      { crm_record_id: '44707000061664007', enquiry_id: 'MGENQ82000', customer_name: 'Other Dealer', dealer_code: '700002', email_address: 'elsewhere@example.com' },
    ],
  });
}

// ---------------------------------------------------------------- reading the email

test('provider shapes (generic, Postmark, Mailgun) normalise to one message', () => {
  const generic = normaliseEmail({ messageId: '<a@x>', from: 'A <a@x.test>', to: 'b@y.test', subject: 'S', date: '2026-11-18T03:31:00Z', text: 'hi' });
  const postmark = normaliseEmail({ MessageID: '<a@x>', From: 'a@x.test', To: 'b@y.test', Subject: 'S', Date: '2026-11-18T03:31:00Z', TextBody: 'hi' });
  const mailgun = normaliseEmail({ 'Message-Id': '<a@x>', sender: 'a@x.test', recipient: 'b@y.test', subject: 'S', timestamp: '1795059060', 'body-plain': 'hi' });
  for (const m of [generic, postmark, mailgun]) {
    assert.equal(m.from, 'a@x.test');
    assert.equal(m.to, 'b@y.test');
    assert.equal(m.text, 'hi');
    assert.equal(m.dedupeKey, 'email:<a@x>', 'the same email via any provider dedupes alike');
  }
  assert.equal(mailgun.receivedAt.toISOString(), new Date(1795059060 * 1000).toISOString());
});

test('an HTML-only email is read as text', () => {
  assert.equal(htmlToText('<p>Status: <b>Contacted</b></p><script>x()</script><br>Email: a@b.test'), 'Status: Contacted\nEmail: a@b.test');
  const m = normaliseEmail({ From: 'a@x.test', Subject: 'S', HtmlBody: '<div>Status: Contacted</div>' });
  assert.equal(m.text, 'Status: Contacted');
  assert.match(m.dedupeKey, /^email-sha:/, 'no Message-ID: the content is the key');
});

test('event times: day/month order comes from the template, the zone handles daylight saving', () => {
  assert.equal(parseEventTime('18/11/2026 2:30 pm').toISOString(), '2026-11-18T03:30:00.000Z');
  assert.equal(parseEventTime('05/07/2026 10:00').toISOString(), '2026-07-05T00:00:00.000Z', 'winter: +10');
  assert.equal(parseEventTime('11/05/2026', { format: 'MDY' }).toISOString(), '2026-11-04T13:00:00.000Z');
  assert.equal(parseEventTime('2026-11-18T03:30:00Z').toISOString(), '2026-11-18T03:30:00.000Z');
  assert.equal(parseEventTime('soon'), null);
});

test('the template reads status, outcome, time and opt-in; other emails are left alone', () => {
  const m = normaliseEmail(email('Reference: MGENQ81997\nStatus: Contacted\nOutcome: Test Drive Completed\nUpdated: 18/11/2026 2:30 pm\nMarketing: Yes'));
  const parsed = parseEmail(TEMPLATE, m);
  assert.equal(parsed.matched, true);
  const [n] = parsed.notifications;
  assert.equal(n.leadStatus, 'Contacted');
  assert.equal(n.enquiryOutcome, 'Test Drive');
  assert.equal(n.eventTime.toISOString(), '2026-11-18T03:30:00.000Z');
  assert.equal(n.eventTimeFromEmail, false);
  assert.equal(n.marketingOptIn, true);

  assert.equal(parseEmail(TEMPLATE, normaliseEmail(email('x', { from: 'news@other.test' }))).matched, false);
  assert.equal(parseEmail(TEMPLATE, normaliseEmail(email('x', { subject: 'Weekly newsletter' }))).matched, false);
});

test('an unreadable notification says why instead of guessing', () => {
  const noId = parseEmail(TEMPLATE, normaliseEmail(email('Status: Contacted')));
  assert.deepEqual([noId.notifications.length, noId.reason], [0, 'NO_LEAD_IDENTIFIER']);
  const noStatus = parseEmail(TEMPLATE, normaliseEmail(email('Reference: MGENQ81997')));
  assert.deepEqual([noStatus.notifications.length, noStatus.reason], [0, 'NO_STATUS_OR_OUTCOME']);
});

test('a scheduled report attachment (CSV/XLSX) gives one notification per row', () => {
  const csv = 'Ref,Lead Status,Result,Last Activity\nMGENQ81997,Contacted,,18/11/2026 14:30\nMGENQ81998,Not Contacted,,17/11/2026 09:00\n';
  const template = { ...TEMPLATE, fields: undefined, csvAttachment: { columns: { enquiryId: 'Ref', status: 'Lead Status', outcome: 'Result', eventTime: 'Last Activity' } } };
  const m = normaliseEmail({ ...email('see attached'), Attachments: [{ Name: 'leads.csv', ContentType: 'text/csv', Content: Buffer.from(csv).toString('base64') }] });
  const parsed = parseEmail(template, m);
  assert.equal(parsed.notifications.length, 2);
  assert.equal(parsed.notifications[0].enquiryId, 'MGENQ81997');
  assert.equal(parsed.notifications[0].leadStatus, 'Contacted');
  assert.equal(parsed.notifications[0].source, 'ATTACHMENT_ROW');

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Ref', 'Lead Status'], ['MGENQ81997', 'Contacted']]), 'S');
  const xlsx = XLSX.write(book, { type: 'base64', bookType: 'xlsx' });
  const fromXlsx = parseEmail(template, normaliseEmail({ ...email('x'), Attachments: [{ Name: 'leads.xlsx', Content: xlsx }] }));
  assert.equal(fromXlsx.notifications[0].leadStatus, 'Contacted');

  assert.equal(parseEmail(template, normaliseEmail(email('no file'))).reason, 'NO_REPORT_ATTACHMENT');
});

// ---------------------------------------------------------------- matching the MG lead

test('matching: strongest identifier first, only within the notifying dealer', async () => {
  const { app } = db();
  assert.equal((await matchLead(app, { reference: '44707000061664004' }, '700001')).method, 'MG_RECORD_ID');
  assert.equal((await matchLead(app, { reference: 'MGENQ81997' }, '700001')).method, 'ENQUIRY_ID');
  assert.equal((await matchLead(app, { email: 'jane@example.com' }, '700001')).method, 'EMAIL');
  const byMobile = await matchLead(app, { mobile: '+61 412 345 678' }, '700001');
  assert.deepEqual([byMobile.method, byMobile.lead.enquiry_id], ['MOBILE', 'MGENQ81997']);
  assert.equal((await matchLead(app, { email: 'elsewhere@example.com' }, '700001')).status, 'UNMATCHED', 'another dealer\'s lead');
});

test('two enquiries for one customer are AMBIGUOUS, never guessed, and a weaker identifier is not tried', async () => {
  const { app } = db();
  const twin = await matchLead(app, { email: 'twin@example.com', mobile: '0499 000 111' }, '700001');
  assert.equal(twin.status, 'AMBIGUOUS');
  assert.equal(twin.candidates.length, 2);
  assert.equal(australianMobile('61412345678'), '0412345678');
  assert.equal(australianMobile('12345'), null);
});

// ---------------------------------------------------------------- verdicts (shadow mode)

const run = (store, body, opts = {}) => processInboundEmail(store.app, { dealer_code: '700001' }, email(body, opts), { template: TEMPLATE });

test('WOULD_APPLY: proposes status, outcome, opt-in and the First Action day; writes nothing', async () => {
  const store = db();
  const before = JSON.stringify(store.tables);
  const result = await run(store, 'Reference: MGENQ81997\nStatus: Contacted\nOutcome: Test Drive Completed\nUpdated: 18/11/2026 2:30 pm\nMarketing: Yes');
  assert.equal(result.mode, 'SHADOW');
  const [r] = result.results;
  assert.equal(r.verdict, 'WOULD_APPLY');
  assert.equal(r.zohoLeadId, '44707000061664004');
  assert.deepEqual(r.changes.map((c) => [c.field, c.to]), [
    ['lead_status', 'Contacted'],
    ['enquiry_outcome', 'Test Drive'],
    ['receive_marketing_updates', true],
    ['first_action_date', '2026-11-18'],
  ]);
  assert.equal(r.identifiers.email, null);
  assert.equal(JSON.stringify(store.tables), before, 'read-only: nothing written');
});

test('NO_CHANGE, OUT_OF_ORDER, UNMAPPED, UNMATCHED and AMBIGUOUS verdicts', async () => {
  const store = db();
  assert.equal((await run(store, 'Reference: MGENQ81997\nStatus: Not Contacted\nUpdated: 18/11/2026 2:30 pm')).results[0].verdict, 'NO_CHANGE');
  assert.equal((await run(store, 'Reference: MGENQ81997\nStatus: Contacted\nUpdated: 10/11/2026 9:00 am')).results[0].verdict, 'OUT_OF_ORDER');
  const unmapped = (await run(store, 'Reference: MGENQ81997\nStatus: Hot Prospect\nUpdated: 18/11/2026 2:30 pm')).results[0];
  assert.deepEqual([unmapped.verdict, unmapped.unmapped], ['UNMAPPED', ['status "Hot Prospect"']]);
  assert.equal((await run(store, 'Reference: MGENQ00000\nStatus: Contacted')).results[0].verdict, 'UNMATCHED');
  assert.equal((await run(store, 'Email: twin@example.com\nStatus: Contacted')).results[0].verdict, 'AMBIGUOUS');
});

test('a notification without its own time uses the email time, and says so', async () => {
  const [r] = (await run(db(), 'Reference: MGENQ81997\nStatus: Contacted')).results;
  assert.equal(r.eventTimeFromEmail, true);
  assert.equal(r.eventTime, '2026-11-18T03:31:00.000Z');
});

test('no template, not a notification, unreadable: each reported, nothing applied', async () => {
  const store = db();
  assert.equal((await processInboundEmail(store.app, { dealer_code: '700001' }, email('x'), {})).verdict, 'NO_TEMPLATE');
  assert.equal((await run(store, 'x', { from: 'news@other.test' })).verdict, 'NOT_A_NOTIFICATION');
  const unparsed = await run(store, 'Status: Contacted');
  assert.deepEqual([unparsed.verdict, unparsed.reason], ['UNPARSED', 'NO_LEAD_IDENTIFIER']);
});

test('no CRM template ships until it is built from a real sample', () => {
  assert.deepEqual(Object.keys(TEMPLATES), []);
  assert.equal(templateFor({ crm_name: 'DealerSocket' }), null);
});
