'use strict';

/**
 * emailTemplateParser.js
 * -----------------------------------------------------------------------
 * Reads a dealer CRM's notification email with a TEMPLATE: plain data that
 * says which emails are this CRM's notifications and where each value sits.
 * One engine for every email-only CRM (DealerSocket, AutoGate, Voyager); a CRM
 * is added by writing its template from a REAL notification sample, never by
 * guessing what the CRM sends.
 *
 * Template shape:
 * {
 *   name: 'dealersocket-status-alert',
 *   match: { fromDomains?: ['x.com'], subjectPattern?: 'regex' },   // all given must hold
 *   fields: {                     // each: a regex with ONE capture group, read from subject + body
 *     reference?, enquiryId?, email?, mobile?, customerName?,
 *     status?, outcome?, eventTime?, marketingOptIn?, privacyAccepted?
 *   },
 *   statusMap?:  { '<dealer text>': '<MG Lead_Status>' },   // matched ignoring case/spacing
 *   outcomeMap?: { '<dealer text>': '<MG Enquiry_Outcome>' },
 *   eventTimeFormat?: 'DMY' | 'MDY' | 'ISO',   // how eventTime is written; DMY for Australian CRMs
 *   timeZone?: 'Australia/Sydney',            // eventTime without an offset is in this zone
 *   csvAttachment?: { columns: { reference?, enquiryId?, email?, mobile?, status?, outcome?, eventTime?, marketingOptIn? } }
 * }
 *
 * A scheduled report emailed as a CSV/XLSX attachment (one row per lead) is read
 * with csvAttachment instead of the body: each row becomes one notification.
 */

const XLSX = require('xlsx');
const { zoneOffsetMs } = require('../../../utils/projectTime');

const BOOLEAN_TRUE = new Set(['yes', 'y', 'true', '1', 'opted in', 'opt in', 'subscribed', 'accepted', 'agreed']);
const BOOLEAN_FALSE = new Set(['no', 'n', 'false', '0', 'opted out', 'opt out', 'unsubscribed', 'declined', 'not accepted']);

const key = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

function matchesTemplate(template, email) {
  const match = template?.match || {};
  if (Array.isArray(match.fromDomains) && match.fromDomains.length) {
    const domain = String(email.from || '').split('@')[1] || '';
    if (!match.fromDomains.some((d) => domain === d.toLowerCase() || domain.endsWith(`.${d.toLowerCase()}`))) return false;
  }
  if (match.subjectPattern && !new RegExp(match.subjectPattern, 'i').test(email.subject || '')) return false;
  return true;
}

function capture(pattern, text) {
  if (!pattern) return null;
  const m = new RegExp(pattern, 'im').exec(text);
  if (!m) return null;
  const value = (m[1] ?? m[0] ?? '').trim();
  return value === '' ? null : value;
}

function mapValue(map, raw) {
  if (!raw || !map) return { value: null, unmapped: raw ? raw : null };
  const hit = Object.entries(map).find(([from]) => key(from) === key(raw));
  return hit ? { value: hit[1], unmapped: null } : { value: null, unmapped: raw };
}

function toBoolean(raw) {
  if (raw === null || raw === undefined) return null;
  const k = key(raw);
  if (BOOLEAN_TRUE.has(k)) return true;
  if (BOOLEAN_FALSE.has(k)) return false;
  return null;
}

/**
 * Reads a time as the CRM writes it. Without an offset the time is wall-clock
 * in `timeZone`. Day/month order comes from the template, never guessed:
 * 05/11/2026 is 5 Nov (DMY) or 11 May (MDY).
 */
function parseEventTime(raw, { format = 'DMY', timeZone = 'Australia/Sydney' } = {}) {
  if (!raw) return null;
  const text = String(raw).trim();
  if (format === 'ISO' || /^\d{4}-\d{2}-\d{2}/.test(text)) {
    const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? new Date(text) : null;
    if (iso && !Number.isNaN(iso.getTime())) return iso;
  }
  const m = text.match(/^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?/i);
  if (!m) return null;
  let year; let month; let day;
  if (m[1].length === 4) { year = +m[1]; month = +m[2]; day = +m[3]; }
  else if (format === 'MDY') { month = +m[1]; day = +m[2]; year = +m[3]; }
  else { day = +m[1]; month = +m[2]; year = +m[3]; }
  if (year < 100) year += 2000;
  let hour = m[4] ? +m[4] : 0;
  const minute = m[5] ? +m[5] : 0;
  const second = m[6] ? +m[6] : 0;
  const meridiem = m[7] ? m[7].toLowerCase()[0] : null;
  if (meridiem === 'p' && hour < 12) hour += 12;
  if (meridiem === 'a' && hour === 12) hour = 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  // Two passes settle the zone offset across a daylight-saving change.
  let utc = wallAsUtc - zoneOffsetMs(timeZone, wallAsUtc);
  utc = wallAsUtc - zoneOffsetMs(timeZone, utc);
  const date = new Date(utc);
  return Number.isNaN(date.getTime()) ? null : date;
}

function buildNotification(raw, template, email, source) {
  const status = mapValue(template.statusMap, raw.status);
  const outcome = mapValue(template.outcomeMap, raw.outcome);
  const eventTime = parseEventTime(raw.eventTime, { format: template.eventTimeFormat, timeZone: template.timeZone });
  return {
    source,
    reference: raw.reference || null,
    enquiryId: raw.enquiryId || null,
    email: raw.email ? String(raw.email).trim().toLowerCase() : null,
    mobile: raw.mobile || null,
    customerName: raw.customerName || null,
    dealerStatus: raw.status || null,
    dealerOutcome: raw.outcome || null,
    leadStatus: status.value,
    enquiryOutcome: outcome.value,
    // Unreadable or missing event time: the email's own time stands in, and says so.
    eventTime: eventTime || email.receivedAt,
    eventTimeFromEmail: !eventTime,
    marketingOptIn: toBoolean(raw.marketingOptIn),
    privacyAccepted: toBoolean(raw.privacyAccepted),
    unmapped: [status.unmapped && `status "${status.unmapped}"`, outcome.unmapped && `outcome "${outcome.unmapped}"`].filter(Boolean),
  };
}

function rowsFromAttachment(attachment) {
  const book = XLSX.read(Buffer.from(attachment.content, 'base64'), { type: 'buffer', raw: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  return sheet ? XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false }) : [];
}

/**
 * @returns {{ matched: boolean, notifications: object[], reason?: string }}
 *   matched false: the email is not this template's (left alone, not an error).
 *   notifications empty with a reason: it is this CRM's email but nothing could be read.
 */
function parseEmail(template, email) {
  if (!template || !matchesTemplate(template, email)) return { matched: false, notifications: [] };

  if (template.csvAttachment) {
    const columns = template.csvAttachment.columns || {};
    const sheet = email.attachments.find((a) => /\.(csv|xlsx?)$/i.test(a.name) || /csv|spreadsheet|excel/i.test(a.contentType));
    if (!sheet) return { matched: true, notifications: [], reason: 'NO_REPORT_ATTACHMENT' };
    const rows = rowsFromAttachment(sheet);
    const read = (row, column) => {
      if (!column) return null;
      const header = Object.keys(row).find((h) => key(h) === key(column));
      const value = header ? String(row[header]).trim() : '';
      return value === '' ? null : value;
    };
    const notifications = rows.map((row) => buildNotification(
      Object.fromEntries(Object.entries(columns).map(([field, column]) => [field, read(row, column)])),
      template, email, 'ATTACHMENT_ROW',
    ));
    return { matched: true, notifications, ...(notifications.length ? {} : { reason: 'EMPTY_REPORT' }) };
  }

  const text = `${email.subject}\n${email.text}`;
  const raw = Object.fromEntries(Object.entries(template.fields || {}).map(([field, pattern]) => [field, capture(pattern, text)]));
  const notification = buildNotification(raw, template, email, 'EMAIL_BODY');
  const identifies = notification.reference || notification.enquiryId || notification.email || notification.mobile;
  const carries = notification.dealerStatus || notification.dealerOutcome
    || notification.marketingOptIn !== null || notification.privacyAccepted !== null;
  if (!identifies || !carries) {
    return { matched: true, notifications: [], reason: !identifies ? 'NO_LEAD_IDENTIFIER' : 'NO_STATUS_OR_OUTCOME' };
  }
  return { matched: true, notifications: [notification] };
}

module.exports = { parseEmail, matchesTemplate, parseEventTime, toBoolean };
