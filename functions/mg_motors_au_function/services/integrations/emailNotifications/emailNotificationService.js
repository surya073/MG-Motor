'use strict';

/**
 * emailNotificationService.js
 * -----------------------------------------------------------------------
 * Email-notification adapter, SHADOW MODE (Dec 2026). For a dealer CRM that has
 * no API for us (DealerSocket/Pentana, AutoGate, Voyager), the dealer's CRM emails
 * a notification to a middleware inbox; this reads it, finds the MG lead and says
 * what it WOULD change in MG. It writes nothing to MG, the leads table or any
 * mapping: live writes are switched on only after the template has been proven
 * against real notifications from that CRM (see the feasibility report).
 *
 * Verdict per notification:
 *   WOULD_APPLY    matched, and at least one MG value would change
 *   NO_CHANGE      matched, MG already holds every value (a repeat or an echo)
 *   OUT_OF_ORDER   matched, but MG's status changed after this event (older news)
 *   UNMATCHED      no MG lead at this dealer for its identifiers
 *   AMBIGUOUS      its identifier fits several MG leads; never guessed between
 *   UNMAPPED       a dealer status/outcome the template has no MG value for
 * An email that is this CRM's but unreadable comes back as UNPARSED with a reason.
 */

const pathPolicy = require('../pathPolicyService');
const { parseUtcDateTime } = require('../../../utils/projectTime');
const { mgToday, isFirstActionUpdate } = require('../oemLeadWriteBack');
const { normaliseEmail } = require('./emailMessage');
const { parseEmail } = require('./emailTemplateParser');
const { matchLead } = require('./emailLeadMatcher');

const MG_STATUSES = new Set(pathPolicy.MG_LEAD_STATUS_VALUES);
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const asFlag = (value) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : null);

function proposedChanges(notification, lead) {
  const changes = [];
  if (notification.leadStatus && MG_STATUSES.has(notification.leadStatus) && !same(notification.leadStatus, lead.lead_status)) {
    changes.push({ field: 'lead_status', from: lead.lead_status || '', to: notification.leadStatus });
  }
  if (notification.enquiryOutcome && !same(notification.enquiryOutcome, lead.enquiry_outcome)) {
    changes.push({ field: 'enquiry_outcome', from: lead.enquiry_outcome || '', to: notification.enquiryOutcome });
  }
  if (notification.marketingOptIn !== null && asFlag(lead.receive_marketing_updates) !== notification.marketingOptIn) {
    changes.push({ field: 'receive_marketing_updates', from: lead.receive_marketing_updates ?? '', to: notification.marketingOptIn });
  }
  if (notification.privacyAccepted !== null && asFlag(lead.accept_privacy_policy) !== notification.privacyAccepted) {
    changes.push({ field: 'accept_privacy_policy', from: lead.accept_privacy_policy ?? '', to: notification.privacyAccepted });
  }
  // The live write would stamp First Action through leadActivityDateFields (once,
  // never later than the test drive); shadow mode shows the day it would use.
  const update = { lead_status: notification.leadStatus || '', enquiry_outcome: notification.enquiryOutcome || '' };
  if (changes.some((c) => c.field === 'lead_status' || c.field === 'enquiry_outcome') && isFirstActionUpdate(update)) {
    changes.push({ field: 'first_action_date', from: '(set only if MG has none)', to: mgToday(notification.eventTime), basis: notification.eventTimeFromEmail ? 'email received time' : 'event time in the notification' });
  }
  return changes;
}

async function judge(catalystApp, notification, dealerCode) {
  const match = await matchLead(catalystApp, notification, dealerCode);
  const base = {
    identifiers: { reference: notification.reference, enquiryId: notification.enquiryId, email: notification.email ? '(present)' : null, mobile: notification.mobile ? '(present)' : null },
    dealerStatus: notification.dealerStatus,
    dealerOutcome: notification.dealerOutcome,
    eventTime: notification.eventTime ? notification.eventTime.toISOString() : null,
    eventTimeFromEmail: notification.eventTimeFromEmail,
    matchedBy: match.method || null,
  };
  if (match.status === 'UNMATCHED') return { ...base, verdict: 'UNMATCHED' };
  if (match.status === 'AMBIGUOUS') return { ...base, verdict: 'AMBIGUOUS', candidates: match.candidates };
  const { lead } = match;
  const withLead = { ...base, zohoLeadId: lead.crm_record_id, enquiryId: lead.enquiry_id };
  if (notification.unmapped.length) return { ...withLead, verdict: 'UNMAPPED', unmapped: notification.unmapped };
  const statusChangedAt = parseUtcDateTime(lead.last_status_update);
  if (notification.leadStatus && statusChangedAt && notification.eventTime && notification.eventTime < statusChangedAt) {
    return { ...withLead, verdict: 'OUT_OF_ORDER', mgStatusChangedAt: statusChangedAt.toISOString() };
  }
  const changes = proposedChanges(notification, lead);
  return { ...withLead, verdict: changes.length ? 'WOULD_APPLY' : 'NO_CHANGE', changes };
}

/**
 * @param {object} integration the dealer's integration (dealer_code used for matching)
 * @param {object} payload the inbound-mail provider's post
 * @param {{ template: object, now?: Date }} options
 */
async function processInboundEmail(catalystApp, integration, payload, { template, now = new Date() } = {}) {
  const email = normaliseEmail(payload, now);
  const summary = { mode: 'SHADOW', dedupeKey: email.dedupeKey, subject: email.subject, receivedAt: email.receivedAt.toISOString() };
  if (!template) return { ...summary, verdict: 'NO_TEMPLATE', results: [] };
  const parsed = parseEmail(template, email);
  if (!parsed.matched) return { ...summary, verdict: 'NOT_A_NOTIFICATION', results: [] };
  if (!parsed.notifications.length) return { ...summary, verdict: 'UNPARSED', reason: parsed.reason, results: [] };
  // Oldest first, so a report holding several events for one lead reads in order.
  const ordered = [...parsed.notifications].sort((a, b) => a.eventTime - b.eventTime);
  const results = [];
  for (const notification of ordered) results.push(await judge(catalystApp, notification, integration.dealer_code));
  const counts = results.reduce((acc, r) => ({ ...acc, [r.verdict]: (acc[r.verdict] || 0) + 1 }), {});
  return { ...summary, verdict: 'PARSED', template: template.name, counts, results };
}

module.exports = { processInboundEmail, proposedChanges };
