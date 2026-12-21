'use strict';

const leadMappingService = require('../leadMappingService');

/**
 * digitalDealerPayload.js
 * -----------------------------------------------------------------------
 * Outbound shaping for Digital Dealer (crm_type = DIGITAL_DEALER), applied by
 * outboundPayloadBuilder.buildOutboundPayload after the generic field mapping.
 * Field NAMES stay in the dealer's field mappings (digitalDealerMappings.js
 * holds the default set); this module owns what a mapping cannot express.
 *
 * Digital Dealer "Lead API for MG Lead Exchange" v1.0 (19 Dec 2026):
 *   - mgLeadId (MG's reference) is required; sent as text, the MG Enquiry ID.
 *     It is also the path key of the lookup and update calls.
 *   - dealerId (MG's dealer code) is required; the adapter sets it from the
 *     connection, so a mapping cannot route a lead to another dealer.
 *   - First_Name, plus Email or Mobile, are required (checked by the adapter).
 *   - Metis takes no MG status or outcome ("Not taken in: Metis sets New"), so
 *     the status / outcome rows, which name the webhook fields, are dropped.
 *   - Blank values are left out (a blank never erases at Metis anyway).
 *   - Message is MG's 2000-character field, so it is capped there.
 * The adapter keeps only the fields MG may update on a PATCH
 * (digitalDealerAdapter.toUpdateBody).
 */

const MG_LEAD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const MESSAGE_KEY = 'Message';
const MESSAGE_MAX_CHARS = 2000;
const BOOLEAN_KEYS = Object.freeze(['Accept_Privacy_Polic', 'Receive_Offers_Updates']);
// Webhook-only names a mapping row may produce, and the dealer id the adapter
// owns; never sent from the mapped lead.
const KEYS_NEVER_SENT = Object.freeze([
  'status', 'outcome', 'leadId', 'lead_id', 'dealerId', 'event_id', 'lostReason', 'testDriveDate', 'soldDate', 'lastUpdated',
  'Lead_Status', 'Enquiry_Outcome',
]);

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && (value.trim() === '' || value.trim() === '-None-'));
}

/** MG's Enquiry ID as Digital Dealer's mgLeadId, or undefined when it cannot be one. */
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
function applyDigitalDealerPayloadRules(payload, leadRow, fieldMappings = []) {
  const out = { ...payload };
  const targetOf = (sourceField) => fieldMappings.find((m) => m.source_field === sourceField)?.target_field;

  // Status and outcome are never sent: their rows name the webhook fields.
  [targetOf('lead_status'), targetOf('enquiry_outcome'), ...KEYS_NEVER_SENT]
    .filter(Boolean)
    .forEach((key) => { delete out[key]; });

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

  if (typeof out[MESSAGE_KEY] === 'string') out[MESSAGE_KEY] = out[MESSAGE_KEY].slice(0, MESSAGE_MAX_CHARS);
  return out;
}

module.exports = {
  MG_LEAD_ID_PATTERN,
  MESSAGE_MAX_CHARS,
  applyDigitalDealerPayloadRules,
  mgLeadIdFor,
};
