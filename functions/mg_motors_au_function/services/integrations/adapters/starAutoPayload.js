'use strict';

const leadMappingService = require('../leadMappingService');
const { isOemOnlyStatus } = require('../pathPolicyService');

/**
 * starAutoPayload.js
 * -----------------------------------------------------------------------
 * Outbound shaping for Star Auto (crm_type = STAR_AUTO), applied by
 * outboundPayloadBuilder.buildOutboundPayload after the generic field mapping.
 * Field NAMES stay in the dealer's field mappings (starAutoMappings.js holds
 * the default set); this module owns what a mapping cannot express.
 *
 * Star Auto's MG Motor lead exchange API v1.0 (11 Dec 2026):
 *   - mgLeadId is required and must be a JSON string: up to 64 letters, digits
 *     and . _ : - (MG sends the MG Enquiry ID, 16 Dec 2026).
 *   - firstName, privacyPolicyAccepted = true, and email or mobile are required.
 *     Anything else is optional and kept as sent; unlisted fields are ignored.
 *   - message is cut at 2000 characters and chatTranscript kept up to 100 KB,
 *     so both are trimmed here rather than silently cut there.
 *   - On PATCH an EMPTY message, enquiryVariant, enquiryPowertrain, chatUrl or
 *     chatTranscript CLEARS it, so blank values are always left out.
 *   - enquiryStatus / enquiryOutcome are stored as sent. MG's own values go on
 *     create (the agreed sample payload); MG workflow states (Update Pending,
 *     Dealer Unavailable, Unattended Alert) are never sent. The status and
 *     outcome mapping rows name Star Auto's webhook fields (status, outcome),
 *     which are read on the way back, never sent.
 * The adapter keeps only the PATCH fields on an update (starAutoAdapter.toUpdateBody).
 */

const MG_LEAD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const MESSAGE_MAX_CHARS = 2000;
const TRANSCRIPT_MAX_BYTES = 100 * 1024;
const STATUS_KEY = 'enquiryStatus';
const OUTCOME_KEY = 'enquiryOutcome';
const BOOLEAN_KEYS = Object.freeze(['privacyPolicyAccepted', 'receiveMarketingUpdates']);
// Webhook-only names a mapping row may produce; never sent to Star Auto.
const KEYS_NEVER_SENT = Object.freeze(['status', 'outcome', 'leadId', 'dealerCode', 'event_id']);

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && (value.trim() === '' || value.trim() === '-None-'));
}

/** At most `maxBytes` of UTF-8, never splitting a character. */
function truncateBytes(text, maxBytes) {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  let out = text.slice(0, maxBytes);
  while (Buffer.byteLength(out) > maxBytes) out = out.slice(0, -1);
  return out;
}

/** MG's Enquiry ID as Star Auto's mgLeadId, or undefined when it cannot be one. */
function mgLeadIdFor(value) {
  if (isBlank(value)) return undefined;
  const text = String(value).trim();
  return MG_LEAD_ID_PATTERN.test(text) ? text : undefined;
}

/**
 * @param {object} payload - flat output of mapZohoLeadToExternal
 * @param {object} leadRow - the MG lead (internal field names)
 * @param {object[]} fieldMappings - the dealer's integration_field_mappings rows
 * @returns {object} a new flat payload; the input is not modified
 */
function applyStarAutoPayloadRules(payload, leadRow, fieldMappings = []) {
  const out = { ...payload };
  const targetOf = (sourceField) => fieldMappings.find((m) => m.source_field === sourceField)?.target_field;

  // MG's status and outcome under the create names; the mapped (webhook) names go.
  const outcomeTarget = targetOf('enquiry_outcome');
  if (outcomeTarget && outcomeTarget !== OUTCOME_KEY) delete out[outcomeTarget];
  const statusTarget = targetOf('lead_status');
  if (statusTarget && statusTarget !== STATUS_KEY) delete out[statusTarget];
  KEYS_NEVER_SENT.forEach((key) => { delete out[key]; });
  const status = String(leadRow?.lead_status ?? '').trim();
  if (!isBlank(status) && !isOemOnlyStatus(status)) out[STATUS_KEY] = status;
  else delete out[STATUS_KEY];
  const outcome = String(leadRow?.enquiry_outcome ?? '').trim();
  if (!isBlank(outcome)) out[OUTCOME_KEY] = outcome;
  else delete out[OUTCOME_KEY];

  // mgLeadId: always text. The mapped value first, then the lead's Enquiry ID.
  const mgLeadIdTarget = targetOf('enquiry_id') || 'mgLeadId';
  const mgLeadId = mgLeadIdFor(out[mgLeadIdTarget]) || mgLeadIdFor(leadRow?.enquiry_id);
  if (mgLeadIdTarget !== 'mgLeadId') delete out[mgLeadIdTarget];
  if (mgLeadId) out.mgLeadId = mgLeadId;
  else delete out.mgLeadId; // the adapter refuses the request with a clear reason

  // Consent and marketing: real booleans; an unreadable value is left out.
  const booleanTargets = new Set([...BOOLEAN_KEYS, ...fieldMappings.filter((m) => m.data_type === 'boolean').map((m) => m.target_field)]);
  booleanTargets.forEach((target) => {
    if (!Object.hasOwn(out, target)) return;
    const value = leadMappingService.parseTriState(out[target]);
    if (value === undefined) delete out[target];
    else out[target] = value;
  });

  Object.keys(out).forEach((key) => {
    if (isBlank(out[key])) delete out[key];
    else if (typeof out[key] === 'string') out[key] = out[key].trim();
  });

  if (typeof out.message === 'string') out.message = out.message.slice(0, MESSAGE_MAX_CHARS);
  if (typeof out.chatTranscript === 'string') out.chatTranscript = truncateBytes(out.chatTranscript, TRANSCRIPT_MAX_BYTES);
  return out;
}

module.exports = {
  MG_LEAD_ID_PATTERN,
  MESSAGE_MAX_CHARS,
  TRANSCRIPT_MAX_BYTES,
  applyStarAutoPayloadRules,
  mgLeadIdFor,
  truncateBytes,
};
