'use strict';

/**
 * emailMessage.js
 * -----------------------------------------------------------------------
 * Email-notification adapter foundation (DealerSocket / AutoGate / Voyager
 * investigation, Dec 2026). Turns one inbound email, as an inbound-mail
 * provider posts it, into one plain shape the rest of the adapter reads:
 *
 *   { messageId, from, to, subject, receivedAt, text, attachments[] }
 *
 * Accepted input shapes (field names from each provider's published inbound
 * format; whichever is present is used):
 *  - generic:  { messageId, from, to, subject, date, text, html, attachments }
 *  - Postmark: { MessageID, From, To, Subject, Date, TextBody, HtmlBody, Attachments[{Name, Content, ContentType}] }
 *  - Mailgun:  { 'Message-Id', sender, recipient, subject, timestamp, 'body-plain', 'body-html' }
 *
 * Nothing here knows any CRM: what a dealer CRM's email says is read by a
 * template (emailTemplateParser.js).
 */

const crypto = require('crypto');

function first(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return null;
}

// Good enough for notification bodies: drops tags, scripts and styles, keeps
// line breaks where block elements ended, decodes the common entities.
function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n\s*\n+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function parseReceivedAt(value) {
  if (value === null || value === undefined || value === '') return null;
  // Mailgun sends Unix seconds.
  if (/^\d{9,11}$/.test(String(value))) return new Date(Number(value) * 1000);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function emailAddress(value) {
  const text = String(value || '');
  const match = text.match(/<([^>]+)>/) || text.match(/[^\s<>,;"]+@[^\s<>,;"]+/);
  return match ? String(match[1] || match[0]).trim().toLowerCase() : '';
}

function normaliseAttachments(list) {
  if (!Array.isArray(list)) return [];
  return list.map((a) => ({
    name: String(first(a.name, a.Name, a.filename) || ''),
    contentType: String(first(a.contentType, a.ContentType, a['content-type']) || ''),
    // Base64, as the providers deliver it.
    content: String(first(a.content, a.Content) || ''),
  })).filter((a) => a.name || a.content);
}

/**
 * @param {object} payload what the inbound-mail provider posted
 * @param {Date} [now] receipt time when the email carries none
 * @returns {{messageId, from, to, subject, receivedAt, text, attachments, dedupeKey}}
 */
function normaliseEmail(payload, now = new Date()) {
  const p = payload || {};
  const html = first(p.html, p.HtmlBody, p['body-html']);
  const plain = first(p.text, p.TextBody, p['body-plain'], p['stripped-text']);
  const text = plain ? String(plain).replace(/\r\n/g, '\n').trim() : htmlToText(html);
  const subject = String(first(p.subject, p.Subject) || '').trim();
  const from = emailAddress(first(p.from, p.From, p.sender));
  const to = emailAddress(first(p.to, p.To, p.recipient));
  const receivedAt = parseReceivedAt(first(p.date, p.Date, p.timestamp)) || now;
  const messageId = String(first(p.messageId, p.MessageID, p['Message-Id'], p['message-id']) || '').trim();
  // The provider's Message-ID is the event id: the same email delivered twice
  // carries it twice. Without one, the content itself is the key.
  const dedupeKey = messageId
    ? `email:${messageId.toLowerCase()}`
    : `email-sha:${crypto.createHash('sha256').update([from, to, subject, text].join('\n')).digest('hex')}`;
  return { messageId, from, to, subject, receivedAt, text, attachments: normaliseAttachments(first(p.attachments, p.Attachments)), dedupeKey };
}

module.exports = { normaliseEmail, htmlToText, emailAddress };
