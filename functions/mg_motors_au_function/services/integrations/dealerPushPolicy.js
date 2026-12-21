'use strict';

/**
 * dealerPushPolicy.js
 * -----------------------------------------------------------------------
 * Pure rules for whether a new MG lead may be pushed to a dealer's CRM:
 * the per-CRM "new leads only" cutoffs, a paused dealer push and the
 * push-from floor. No I/O. Moved out of crmIntegrationService.js unchanged;
 * it still re-exports the public ones.
 */

const { campaignFor: autoPlayCampaignFor } = require('./adapters/autoPlayPayload');
const { isAutoPlayNewLeadsOnly, isDealerStudioNewLeadsOnly, isFusionSdNewLeadsOnly, isIndiqatorNewLeadsOnly, isStarAutoNewLeadsOnly, isDigitalDealerNewLeadsOnly } = require('../../config/env');
const { parseProjectDateTime, parseUtcDateTime: parseUtcDate } = require('../../utils/projectTime');

function isEnabled(value) {
  return !(
    value === false || value === 0 ||
    String(value).toLowerCase() === 'false' || String(value) === '0'
  );
}

/**
 * When the lead was created at MG, as a Date, or null when unknown.
 * `assigned_date` holds the CRM's real Created_Time, stored in UTC. A row that has
 * none falls back to the row's own CREATEDTIME (project time, in PROJECT_TIMEZONE,
 * with a trailing :ms).
 */
function leadCreatedAt(leadRow) {
  const assigned = parseUtcDate(leadRow?.assigned_date);
  if (assigned) return assigned;
  return parseProjectDateTime(leadRow?.CREATEDTIME);
}

/**
 * When this dealer was connected, as a Date, or null if unknown.
 * `connected_at` (UTC, written by the code) wins when present: it survives a copy of
 * the data to another project, where the row's CREATEDTIME becomes the copy time.
 * Otherwise the row's own CREATEDTIME (project time, in PROJECT_TIMEZONE, with a
 * trailing :ms).
 */
function dealerConnectedAt(integration) {
  const explicit = parseUtcDate(integration?.connected_at);
  if (explicit) return explicit;
  return parseProjectDateTime(integration?.CREATEDTIME);
}

/**
 * Dealer Studio (DEALER_STUDIO_NEW_LEADS_ONLY), Fusion SD (FUSION_SD_NEW_LEADS_ONLY), AutoPlay
 * (AUTOPLAY_NEW_LEADS_ONLY), Indiqator (INDIQATOR_NEW_LEADS_ONLY), Star Auto
 * (STAR_AUTO_NEW_LEADS_ONLY) and Digital Dealer (DIGITAL_DEALER_NEW_LEADS_ONLY), all on by default: true for a lead
 * created before this dealer was connected, so a dealer's earlier leads are never
 * pushed, whichever day it is connected. A lead or dealer with no readable date is
 * not blocked.
 */
function isBeforeDealerStudioCutoff(integration, leadRow, enabled) {
  const type = integration?.crm_type;
  const newLeadsOnly = { DEALER_STUDIO: isDealerStudioNewLeadsOnly, FUSION_SD: isFusionSdNewLeadsOnly, AUTOPLAY: isAutoPlayNewLeadsOnly, INDIQATOR: isIndiqatorNewLeadsOnly, STAR_AUTO: isStarAutoNewLeadsOnly, DIGITAL_DEALER: isDigitalDealerNewLeadsOnly }[type];
  if (!newLeadsOnly) return false;
  const on = enabled === undefined ? newLeadsOnly() : enabled;
  if (!on) return false;
  const connectedAt = dealerConnectedAt(integration);
  const created = leadCreatedAt(leadRow);
  return connectedAt !== null && created !== null && created < connectedAt;
}

/**
 * The per-dealer "push leads" switch (dealer_integrations.push_enabled). A row with
 * no value is ON, so a dealer that was never switched off behaves as before.
 */
function isDealerPushPaused(integration) {
  return !isEnabled(integration?.push_enabled);
}

/**
 * When the push was last resumed with "skip the queued leads"
 * (dealer_integrations.push_from_at, UTC): leads created before it are not sent.
 */
function dealerPushFrom(integration) {
  const value = String(integration?.push_from_at || '').trim();
  if (!value) return null;
  const parsed = new Date(`${value.replace(' ', 'T').slice(0, 19)}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The earliest creation time of a lead that may still be waiting for this dealer:
 * the later of the dealer's connect time and its last "skip the queued leads".
 */
function dealerPushFloor(integration) {
  const times = [dealerConnectedAt(integration), dealerPushFrom(integration)].filter(Boolean);
  return times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
}

/**
 * Why a lead that is not yet in the dealer CRM must not be created there now, or
 * null. DEALER_PUSH_PAUSED: the dealer's switch is off. Before-cutoff reasons: it
 * was created before the dealer connected, or before the last resume that skipped
 * the queue. AUTOPLAY_NO_CAMPAIGN: AutoPlay has no campaign for its enquiry type.
 */
function newLeadSkipReason(integration, leadRow) {
  if (isDealerPushPaused(integration)) return 'DEALER_PUSH_PAUSED';
  if (isBeforeDealerStudioCutoff(integration, leadRow)) return 'DEALER_STUDIO_BEFORE_CUTOFF';
  // AutoPlay takes leads only for the campaigns it has given us (Book a Test
  // Drive so far; MG, 26 Nov 2026). Any other enquiry type is not created there.
  if (integration?.crm_type === 'AUTOPLAY' && !autoPlayCampaignFor(leadRow)) return 'AUTOPLAY_NO_CAMPAIGN';
  const from = dealerPushFrom(integration);
  const created = leadCreatedAt(leadRow);
  if (from && created && created < from) return 'BEFORE_PUSH_RESUME';
  return null;
}

module.exports = {
  isEnabled,
  leadCreatedAt,
  dealerConnectedAt,
  isBeforeDealerStudioCutoff,
  isDealerPushPaused,
  dealerPushFrom,
  dealerPushFloor,
  newLeadSkipReason,
};
