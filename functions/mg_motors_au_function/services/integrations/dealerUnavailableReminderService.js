'use strict';

/**
 * dealerUnavailableReminderService.js
 * -----------------------------------------------------------------------
 * Daily reminder of every enquiry still marked "Dealer Unavailable" (MG weekly
 * meeting, 15 Dec 2026). The Unhappy 3 alert is sent once, when a lead first
 * escalates; a lead that then stayed stuck (for example one the push policy
 * now skips, so it is never retried and logs nothing) went unnoticed for weeks.
 * This lists them all, once a day, with how long each has been failing and
 * whether the middleware will still recover it on its own or someone must act.
 *
 * Read-only: it never changes a lead, a mapping or a dealer. No email is sent
 * when nothing is stuck.
 */

const logger = require('../../utils/logger');
const { projectDay, parseUtcDateTime } = require('../../utils/projectTime');
const { getDealerUnavailableReminderConfig, isPauseAuthFailedRetriesEnabled } = require('../../config/env');
const integrationAlertService = require('./integrationAlertService');
const emailTemplates = require('./emailTemplates');
const { newLeadSkipReason } = require('./dealerPushPolicy');
const {
  DEALERS_TABLE, DEALER_INTEGRATIONS_TABLE, LEAD_INTEGRATIONS_TABLE, LEADS_TABLE, safeQuoteForZcql,
} = require('./integrationTables');

const DEALER_UNAVAILABLE = 'Dealer Unavailable';
const MAX_LEADS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

// Why a lead the push policy skips is not retried, in words MG can act on.
const SKIP_REASON_TEXT = Object.freeze({
  DEALER_PUSH_PAUSED: 'the dealer\'s "Push leads" switch is off',
  DEALER_STUDIO_BEFORE_CUTOFF: 'it was created before this dealer was connected',
  BEFORE_PUSH_RESUME: 'it was created before pushing was resumed with "skip the queued leads"',
  AUTOPLAY_NO_CAMPAIGN: 'AutoPlay has no campaign for its enquiry type',
});

const rowsOf = (rows, table) => (rows || []).map((row) => row[table] || row);

async function query(catalystApp, sql) {
  return catalystApp.zcql().executeZCQLQuery(sql);
}

async function inChunks(ids, fn) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    if (chunk.length) out.push(...await fn(chunk.map((id) => `'${safeQuoteForZcql(id)}'`).join(',')));
  }
  return out;
}

/**
 * What happens to the lead next: `auto` true when the middleware still retries it
 * by itself, false when a person has to act; `text` says which and why.
 */
function recoveryState(lead, mapping, integration) {
  if (!integration) {
    return { auto: false, text: 'No CRM integration for this dealer: send the enquiry to the dealer manually.' };
  }
  const delivered = Boolean(mapping?.external_crm_lead_id);
  const skip = delivered ? null : newLeadSkipReason(integration, lead);
  if (skip) {
    return {
      auto: false,
      text: `Not retried automatically: ${SKIP_REASON_TEXT[skip] || skip}. Send it to the dealer manually or close it in MG.`,
    };
  }
  if (!mapping || !['FAILED', 'FAILED_CRITICAL'].includes(mapping.sync_status)) {
    return {
      auto: false,
      text: `Not in the retry queue (delivery state ${mapping?.sync_status || 'none'}). Retry it from Lead Exchange or send it manually.`,
    };
  }
  if (
    isPauseAuthFailedRetriesEnabled() && mapping.last_error === 'AUTHENTICATION_FAILED'
    && integration.MODIFIEDTIME && mapping.MODIFIEDTIME
    && String(integration.MODIFIEDTIME) <= String(mapping.MODIFIEDTIME)
  ) {
    return {
      auto: false,
      text: 'Retries paused: the dealer\'s CRM credentials were rejected. Fix and save the dealer integration; retries then resume.',
    };
  }
  return { auto: true, text: 'Still being retried automatically every 15 minutes; it goes through once the dealer CRM accepts it.' };
}

/** Every enquiry MG currently holds as Dealer Unavailable, oldest failure first. */
async function buildDealerUnavailableReminder(catalystApp, now = new Date()) {
  const leads = rowsOf(await query(catalystApp,
    `SELECT ROWID, crm_record_id, customer_name, dealer_code, lead_status, sync_status, assigned_date, CREATEDTIME, MODIFIEDTIME `
    + `FROM ${LEADS_TABLE} WHERE lead_status = '${DEALER_UNAVAILABLE}' ORDER BY ROWID ASC LIMIT 0, ${MAX_LEADS}`), LEADS_TABLE)
    .filter((lead) => lead.crm_record_id);

  const ids = leads.map((lead) => String(lead.crm_record_id));
  const mappings = ids.length ? rowsOf(await inChunks(ids, (list) => query(catalystApp,
    `SELECT zoho_lead_id, integration_id, dealer_code, sync_status, last_error, retry_count, failure_streak_started_at, `
    + `last_attempted_at, external_crm_lead_id, MODIFIEDTIME FROM ${LEAD_INTEGRATIONS_TABLE} WHERE zoho_lead_id IN (${list})`)),
  LEAD_INTEGRATIONS_TABLE) : [];
  const integrations = rowsOf(await query(catalystApp, `SELECT * FROM ${DEALER_INTEGRATIONS_TABLE}`), DEALER_INTEGRATIONS_TABLE);
  const codes = [...new Set(leads.map((lead) => lead.dealer_code).filter(Boolean).map(String))];
  const dealers = codes.length ? rowsOf(await inChunks(codes, (list) => query(catalystApp,
    `SELECT dealer_code, dealer_name FROM ${DEALERS_TABLE} WHERE dealer_code IN (${list})`)), DEALERS_TABLE) : [];
  const dealerName = new Map(dealers.map((d) => [String(d.dealer_code), d.dealer_name]));

  const items = leads.map((lead) => {
    const code = String(lead.dealer_code || '');
    const integration = integrations.find((row) => String(row.dealer_code) === code) || null;
    const mapping = mappings.find((row) => String(row.zoho_lead_id) === String(lead.crm_record_id)
      && (!integration || String(row.integration_id) === String(integration.ROWID))) || null;
    const failingSince = parseUtcDateTime(mapping?.failure_streak_started_at) || parseUtcDateTime(lead.assigned_date);
    const state = recoveryState(lead, mapping, integration);
    return {
      leadId: String(lead.crm_record_id),
      customerName: lead.customer_name || '',
      dealerCode: code || 'unrouted',
      dealerName: dealerName.get(code) || '',
      crmType: integration?.crm_type || '',
      failingSince,
      daysFailing: failingSince ? Math.max(0, Math.floor((now.getTime() - failingSince.getTime()) / DAY_MS)) : null,
      lastError: mapping?.last_error || '',
      retryCount: mapping?.retry_count ? Number(mapping.retry_count) : 0,
      autoRecovering: state.auto,
      nextStep: state.text,
    };
  }).sort((a, b) => (a.failingSince?.getTime() ?? Infinity) - (b.failingSince?.getTime() ?? Infinity));

  return {
    generatedAt: now,
    items,
    needsAction: items.filter((item) => !item.autoRecovering),
    dealers: new Set(items.map((item) => item.dealerCode)).size,
    truncated: leads.length >= MAX_LEADS,
  };
}

const dayLabel = (item) => (item.daysFailing === null ? 'unknown' : `${item.daysFailing} day${item.daysFailing === 1 ? '' : 's'}`);
const since = (item) => (item.failingSince ? projectDay(item.failingSince) : 'unknown');
const dealerLabel = (item) => `${item.dealerName ? `${item.dealerName} ` : ''}(${item.dealerCode}${item.crmType ? `, ${item.crmType}` : ''})`;

function renderText(report) {
  const out = [
    'MG LEAD EXCHANGE - DEALER UNAVAILABLE REMINDER',
    projectDay(report.generatedAt),
    '',
    `${report.items.length} enquir${report.items.length === 1 ? 'y is' : 'ies are'} still marked "Dealer Unavailable" in MG `
      + `(${report.dealers} dealer${report.dealers === 1 ? '' : 's'}); ${report.needsAction.length} need${report.needsAction.length === 1 ? 's' : ''} someone to act.`,
    'These have not reached the dealer\'s CRM. Until they do, make sure the dealer has them (the email fallback) or close them in MG.',
  ];
  if (report.truncated) out.push('', `NOTE: only the first ${MAX_LEADS} are listed.`);
  report.items.forEach((item) => {
    out.push(
      '',
      `${item.customerName || '(no name)'} (${item.leadId})`,
      `  Dealer         ${dealerLabel(item)}`,
      `  Failing since  ${since(item)} (${dayLabel(item)})`,
      ...(item.lastError ? [`  Last error     ${item.lastError}${item.retryCount ? `, ${item.retryCount} attempt(s)` : ''}`] : []),
      `  ${item.autoRecovering ? 'Next          ' : 'ACTION NEEDED '} ${item.nextStep}`,
    );
  });
  return out.join('\n');
}

function renderHtml(report) {
  const { layout, section, esc, FONT, COLORS, TONES, APP_URL, button } = emailTemplates;
  const card = (item) => {
    const tone = item.autoRecovering ? TONES.P2 : TONES.P1;
    return `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border:1px solid ${COLORS.line};border-left:4px solid ${tone.bar};border-radius:8px;border-collapse:separate;margin:0 0 12px">
        <tr><td style="padding:14px 16px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
            <td style="font:700 11px/1.6 ${FONT};color:${tone.fg};letter-spacing:.04em">${item.autoRecovering ? 'RETRYING' : 'ACTION NEEDED'} &middot; ${esc(dealerLabel(item))}</td>
            <td align="right" style="font:700 13px/1.6 ${FONT};color:${COLORS.ink};white-space:nowrap">${esc(dayLabel(item))}</td>
          </tr></table>
          <div style="font:600 15px/1.45 ${FONT};color:${COLORS.ink};margin:4px 0 2px">${esc(item.customerName || '(no name)')}</div>
          <div style="font:400 12px/1.6 ${FONT};color:${COLORS.muted}">Enquiry ${esc(item.leadId)} &middot; failing since ${esc(since(item))}${item.lastError ? ` &middot; ${esc(item.lastError)}` : ''}${item.retryCount ? ` &middot; ${esc(item.retryCount)} attempt(s)` : ''}</div>
          <div style="font:400 13px/1.55 ${FONT};color:${COLORS.body};margin-top:8px">${esc(item.nextStep)}</div>
        </td></tr>
      </table>`;
  };
  const summary = `${report.items.length} enquir${report.items.length === 1 ? 'y is' : 'ies are'} still Dealer Unavailable across ${report.dealers} dealer${report.dealers === 1 ? '' : 's'}; ${report.needsAction.length} need${report.needsAction.length === 1 ? 's' : ''} someone to act.`;
  const rowsHtml = [
    section('What this means', `<div style="font:400 13px/1.6 ${FONT};color:${COLORS.body}">These enquiries have not reached the dealer's CRM. Until they do, make sure the dealer has them (the email fallback) or close them in MG. Oldest first.</div>`),
    report.truncated ? section('Partial list', `<div style="font:400 13px/1.6 ${FONT};color:${COLORS.body}">Only the first ${MAX_LEADS} are listed.</div>`) : '',
    section('Still Dealer Unavailable', report.items.map(card).join('')),
    `<tr><td style="padding:0 32px 30px">${button(APP_URL, 'Open Lead Exchange')}</td></tr>`,
  ].join('');
  return layout({
    preheader: summary,
    tone: report.needsAction.length ? TONES.P1 : TONES.P2,
    eyebrow: `Daily reminder · ${projectDay(report.generatedAt)}`,
    title: 'Dealer Unavailable — still open',
    summary,
    rowsHtml,
    width: 640,
  });
}

/**
 * Builds the reminder and emails it, unless it is turned off, nothing is stuck, or
 * `dryRun` is set (then the report is returned and nothing is sent).
 */
async function sendDealerUnavailableReminder(catalystApp, { dryRun = false, now = new Date() } = {}) {
  const config = getDealerUnavailableReminderConfig();
  if (!config.enabled) return { skipped: true, reason: 'DISABLED' };

  const report = await buildDealerUnavailableReminder(catalystApp, now);
  const result = {
    stuck: report.items.length,
    needsAction: report.needsAction.length,
    dealers: report.dealers,
    leads: report.items.map(({ leadId, dealerCode, daysFailing, autoRecovering }) => ({ leadId, dealerCode, daysFailing, autoRecovering })),
  };
  if (report.items.length === 0) return { ...result, email: { sent: false, reason: 'NOTHING_STUCK' } };
  if (dryRun) return { ...result, dryRun: true, email: { sent: false, reason: 'DRY_RUN' } };

  const email = await integrationAlertService.sendConfiguredEmail(catalystApp, {
    subject: `[REMINDER] ${report.items.length} enquir${report.items.length === 1 ? 'y' : 'ies'} still Dealer Unavailable — ${projectDay(now)}`,
    content: renderText(report),
    html: renderHtml(report),
    recipientEnv: config.recipientEnv,
  });
  logger.info('dealerUnavailableReminderService',
    `Dealer Unavailable reminder: ${report.items.length} stuck, ${report.needsAction.length} need action; emailSent=${email.sent}`);
  return { ...result, email };
}

module.exports = {
  buildDealerUnavailableReminder, sendDealerUnavailableReminder, recoveryState, renderText, renderHtml,
};
