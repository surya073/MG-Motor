'use strict';

/**
 * testEmailService.js
 * -----------------------------------------------------------------------
 * Sends one sample of every email the lead exchange sends, so a sender or
 * recipient change can be proven end to end (POST /cron/test-alert {all:true}).
 * Every subject starts with [TEST]. Alert samples use made-up TEST- leads; the
 * daily error report and the Dealer Unavailable reminder are built from real
 * data, read-only. Nothing is queued, logged as an alert, or written.
 */

const emailTemplates = require('./emailTemplates');
const integrationAlertService = require('./integrationAlertService');
const dailyErrorReportService = require('./dailyErrorReportService');
const dealerUnavailableReminderService = require('./dealerUnavailableReminderService');
const { SCENARIOS } = require('./pathPolicyService');

const TEST = '[TEST] ';

// A sample reason per scenario, worded like the real ones.
const SAMPLE_REASON = Object.freeze({
  'Unhappy 1': 'EXTERNAL_CRM_ERROR: HTTP 503 Service Unavailable',
  'Unhappy 2': 'LEAD_VALIDATION_FAILED: mobile_number is missing',
  'Unhappy 3': 'AUTHENTICATION_FAILED: delivery failing for 24h 10m; 1 enquiry affected; 96 attempts',
  'Unhappy 4': 'ZOHO_ACK_UPDATE_FAILED: MG CRM rejected the status write-back',
  'Unhappy 5': 'DEALER_NOT_FOUND: no active integration for dealer code',
  'Unhappy 6': 'OWNERSHIP_CONFLICT: dealer changed an MG-owned field',
  'Unhappy 7': 'OUT_OF_ORDER_EVENT: older dealer update arrived after a newer one',
  'Unhappy 8': 'CONSENT_HOLD: privacy consent withdrawn',
  'Unhappy 9': 'DEALER_REJECTED: dealer rejected the enquiry',
  'Unhappy 10': 'SLA_BREACH: no dealer action within 24 hours',
  'Unhappy 11': 'DEALER_ACK_MISSING_ID: dealer accepted the lead but returned no record id',
  'Unhappy 12': 'DEALER_OFFBOARDING: dealer CRM is being migrated',
});

function sampleFailures(now) {
  return Object.keys(SAMPLE_REASON).map((code, index) => ({
    scenario_code: code,
    scenario_message: SCENARIOS[code]?.message || code,
    priority: SCENARIOS[code]?.priority || 'P2',
    dealer_code: 'TEST01',
    lead_id: `TEST-${String(index + 1).padStart(4, '0')}`,
    reason: SAMPLE_REASON[code],
    CREATEDTIME: new Date(now.getTime() - (12 - index) * 60000).toISOString().replace('T', ' ').slice(0, 19),
  }));
}

async function send(catalystApp, kind, { subject, content, html, recipientEnv = 'INTEGRATION_ALERT_TO_EMAILS' }) {
  try {
    const result = await integrationAlertService.sendConfiguredEmail(catalystApp, {
      subject: `${TEST}${subject}`, content, html, recipientEnv,
    });
    return { kind, subject: `${TEST}${subject}`, recipientEnv, sent: Boolean(result.sent), channel: result.channel, error: result.sent ? undefined : result.reason };
  } catch (err) {
    return { kind, subject: `${TEST}${subject}`, recipientEnv, sent: false, error: err.message };
  }
}

async function sendAllTestEmails(catalystApp, now = new Date()) {
  const results = [];

  const smtp = emailTemplates.renderTestEmail({ sentAt: now, channel: integrationAlertService.smtpConfigured() ? 'SMTP' : 'Catalyst Email' });
  results.push(await send(catalystApp, 'SMTP test', { subject: smtp.subject, content: smtp.text, html: smtp.html }));

  const batch = emailTemplates.renderBatchAlertEmail({ failures: sampleFailures(now), generatedAt: now });
  results.push(await send(catalystApp, 'Integration failure alert (Unhappy 1-12)', { subject: batch.subject, content: batch.text, html: batch.html }));

  const recovery = emailTemplates.renderAlertEmail({
    scenarioCode: 'Happy 4',
    scenarioMessage: 'Integration recovery (replay)',
    priority: '',
    dealerCode: 'TEST01',
    leadId: 'TEST-0099',
    customerName: 'Test Customer',
    reason: 'Delivered to the dealer CRM after 45 minute(s) of failure; delivery attempts: 3',
  });
  results.push(await send(catalystApp, 'Recovery notice (Happy 4)', { subject: recovery.subject, content: recovery.text, html: recovery.html }));

  try {
    const report = await dailyErrorReportService.buildDailyErrorReport(catalystApp);
    results.push(await send(catalystApp, 'Daily error report', {
      subject: `[DAILY REPORT] MG Lead Exchange`,
      content: dailyErrorReportService.renderText(report),
      html: dailyErrorReportService.renderHtml(report),
      recipientEnv: 'DAILY_ERROR_REPORT_TO_EMAILS',
    }));
  } catch (err) {
    results.push({ kind: 'Daily error report', sent: false, error: err.message });
  }

  try {
    const reminder = await dealerUnavailableReminderService.buildDealerUnavailableReminder(catalystApp, now);
    const config = require('../../config/env').getDealerUnavailableReminderConfig();
    results.push(reminder.items.length
      ? await send(catalystApp, 'Dealer Unavailable reminder', {
        subject: `[REMINDER] ${reminder.items.length} enquir${reminder.items.length === 1 ? 'y' : 'ies'} still Dealer Unavailable`,
        content: dealerUnavailableReminderService.renderText(reminder),
        html: dealerUnavailableReminderService.renderHtml(reminder),
        recipientEnv: config.recipientEnv,
      })
      : { kind: 'Dealer Unavailable reminder', sent: false, error: 'NOTHING_STUCK (not sent when no enquiry is stuck)' });
  } catch (err) {
    results.push({ kind: 'Dealer Unavailable reminder', sent: false, error: err.message });
  }

  return { sent: results.filter((r) => r.sent).length, total: results.length, results };
}

module.exports = { sendAllTestEmails, sampleFailures };
