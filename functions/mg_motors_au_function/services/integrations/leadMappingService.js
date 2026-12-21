'use strict';

const { normalizeStatus, OPTIONAL_DELIVERY_VALUE_FIELDS, REQUIRED_DELIVERY_MAPPING_FIELDS } = require('./pathPolicyService');

/**
 * leadMappingService.js
 * -----------------------------------------------------------------------
 * Pure field/status transformation — no I/O beyond reading mapping config
 * rows already loaded by the caller. Keeps crmIntegrationService free of
 * transformation logic so it can focus on orchestration.
 */

/**
 * Transforms a Zoho lead object into the external CRM's payload shape
 * using the integration's field mappings. Throws FIELD_MAPPING_INVALID
 * if a required target field has no source value.
 */
function isTrue(value) {
  return value === true || String(value).toLowerCase() === 'true' || String(value) === '1';
}

/**
 * Reads a yes/no value as true, false or unknown (undefined). Anything that
 * is not clearly one or the other is unknown, so a consent nobody recorded
 * is never turned into a refusal. Unlike isTrue(), it never defaults to
 * false (audit H1).
 */
function parseTriState(value) {
  if (value === true || value === false) return value;
  const text = String(value ?? '').trim().toLowerCase();
  if (['true', 'yes', 'y', '1'].includes(text)) return true;
  if (['false', 'no', 'n', '0'].includes(text)) return false;
  return undefined;
}

/**
 * Mapping sources computed from the lead when it is sent rather than stored,
 * each with the stored field it is computed from (null for a fixed value).
 * Fusion only displays an enum value that is on the dealer's list (Fusion,
 * 13 Oct 2026): enquiry_channel turns MG's lead source into Fusion's enquiry
 * type, and lead_origin is Fusion's origin for every lead MG sends.
 */
const DERIVED_SOURCE_FIELDS = Object.freeze({
  enquiry_channel: 'lead_source',
  lead_origin: null,
  // Stored with LEAD_NAME_PARTS=true (config/env.js); a lead stored without
  // them falls back to customer_name, the full name.
  first_name: 'customer_name',
  last_name: 'customer_name',
});

/**
 * The full name split the way MG stores it when we write it back
 * (oemFieldTranslation.toZohoApiFields): the first word is the first name and
 * the rest the last name. A single word goes out as the first name with no last
 * name, as before, so nothing is cleared at the dealer.
 */
function splitFullName(fullName) {
  const parts = String(fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first_name: parts[0] || '', last_name: undefined };
  return { first_name: parts[0], last_name: parts.slice(1).join(' ') };
}

function deriveSourceFields(lead) {
  const channel = String(lead?.lead_source || '').toLowerCase().replace(/[^a-z]/g, '');
  let enquiryChannel = 'Internet';
  if (channel === 'phone') enquiryChannel = 'Phone';
  else if (channel === 'walkin') enquiryChannel = 'Walk In';
  const hasNameParts = ['first_name', 'last_name'].some((field) => String(lead?.[field] ?? '').trim() !== '');
  // Every dealer CRM (Dealer Studio, Fusion SD, AutoPlay and any added later)
  // gets the name as first + last parts. Sent the full name as the first name
  // with no last name, a CRM that keeps its own last name posts back
  // "<full name> <its last name>"; MG took that as a dealer edit and every round
  // trip appended the surname again ("Lyall Stevens STEVENS STEVENS"; MG weekly
  // meeting, 15 Dec 2026). Sent the parts as MG stores them, what comes back
  // joins to MG's own name: no change. Stored parts (LEAD_NAME_PARTS) win.
  const split = hasNameParts ? null : splitFullName(lead?.customer_name);
  return {
    enquiry_channel: enquiryChannel,
    lead_origin: 'Manufacturer Lead',
    first_name: hasNameParts ? String(lead.first_name ?? '') : split.first_name,
    last_name: hasNameParts ? String(lead.last_name ?? '') : split.last_name,
  };
}

// Fusion SD routes a lead by the dealer's own API credentials and does not
// need MG's dealer code (Fusion, 13 Oct 2026).
const FUSION_NOT_REQUIRED_FIELDS = Object.freeze(['dealer_code']);

/**
 * The mandatory MG fields (pathPolicy.REQUIRED_DELIVERY_MAPPING_FIELDS) that
 * a dealer's field mapping leaves out. For Dealer Studio, name and model parts
 * count and lead_source is not needed. For Fusion SD only, the dealer code
 * is not needed and a derived source counts as mapping the field it is
 * computed from; every other CRM type is checked exactly as before.
 */
function missingDeliveryMappingFields(sourceFields, crmType) {
  const covered = new Set(sourceFields);
  if (crmType === 'DEALER_STUDIO') {
    // Dealer Studio takes the name as first_name / last_name and the model as
    // fields.model; its `source` is fixed ("Manufacturer"), so lead_source is
    // not mapped.
    if (covered.has('first_name') || covered.has('last_name')) covered.add('customer_name');
    if (covered.has('enquiry_model')) covered.add('vehicle_model');
    covered.add('lead_source');
  }
  if (crmType === 'AUTOPLAY') {
    // AutoPlay takes the name as contact.firstName / lastName and the model as
    // vehicle.model. Source, dealer and campaign are AutoPlay ids from the
    // dealer's settings, and AutoPlay owns lead progress (no status is sent).
    if (covered.has('first_name') || covered.has('last_name')) covered.add('customer_name');
    if (covered.has('enquiry_model')) covered.add('vehicle_model');
    ['lead_source', 'dealer_code', 'lead_status'].forEach((field) => covered.add(field));
  }
  if (crmType === 'INDIQATOR') {
    // Indiqator takes the name as customerInformation.firstName / lastName and
    // the model as vehicleOfInterest.model. Its enquirySource is fixed, the seller
    // comes from the dealer's department, consent goes to additionalInformation
    // from the lead itself, and Indiqator owns lead progress (no status is sent).
    if (covered.has('first_name') || covered.has('last_name')) covered.add('customer_name');
    if (covered.has('enquiry_model')) covered.add('vehicle_model');
    ['lead_source', 'dealer_code', 'lead_status', 'accept_privacy_policy'].forEach((field) => covered.add(field));
  }
  if (crmType === 'STAR_AUTO') {
    // Star Auto takes the name as firstName / lastName and the model as
    // enquiryModel. The dealer code is in the URL, the lead source is not sent
    // (pending MG's answer to Star Auto, 16 Dec 2026), and MG's status goes on
    // create as enquiryStatus from the lead itself (starAutoPayload.js).
    if (covered.has('first_name') || covered.has('last_name')) covered.add('customer_name');
    if (covered.has('enquiry_model')) covered.add('vehicle_model');
    ['lead_source', 'dealer_code', 'lead_status'].forEach((field) => covered.add(field));
  }
  if (crmType === 'DIGITAL_DEALER') {
    // Digital Dealer takes the name as First_Name / Last_Name and the model as
    // Enquiry_Model. MG's dealer code goes as dealerId from the connection, every
    // lead on the key is recorded with the source MG Lead Exchange, and Metis sets
    // its own stage (no MG status is sent; digitalDealerPayload.js).
    if (covered.has('first_name') || covered.has('last_name')) covered.add('customer_name');
    if (covered.has('enquiry_model')) covered.add('vehicle_model');
    ['lead_source', 'dealer_code', 'lead_status'].forEach((field) => covered.add(field));
  }
  if (crmType === 'FUSION_SD') {
    sourceFields.forEach((field) => {
      if (DERIVED_SOURCE_FIELDS[field]) covered.add(DERIVED_SOURCE_FIELDS[field]);
    });
    FUSION_NOT_REQUIRED_FIELDS.forEach((field) => covered.add(field));
  }
  return REQUIRED_DELIVERY_MAPPING_FIELDS.filter((field) => !covered.has(field));
}

function mapZohoLeadToExternal(zohoLead, fieldMappings, { excludeSourceFields = [] } = {}) {
  const payload = {};
  const missingRequired = [];
  const excluded = new Set(excludeSourceFields);

  fieldMappings.forEach((mapping) => {
    if (excluded.has(mapping.source_field)) return;
    const value = zohoLead[mapping.source_field];
    const isEmpty = value === undefined || value === null || value === '';
    // Optional values are omitted when empty rather than sent as '' (which a
    // dealer picklist would reject) or treated as a missing required field.
    if (isEmpty && OPTIONAL_DELIVERY_VALUE_FIELDS.includes(mapping.source_field)) return;
    if (isEmpty && isTrue(mapping.required)) {
      missingRequired.push(mapping.source_field);
      return;
    }
    if (value !== undefined) {
      payload[mapping.target_field] = value;
    }
  });

  if (missingRequired.length > 0) {
    const err = new Error(`Missing required fields: ${missingRequired.join(', ')}`);
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  return payload;
}

/**
 * Reverse direction: external CRM payload -> Zoho-shaped update object.
 * Unlike the outbound direction, missing fields are simply omitted
 * (a partial webhook update shouldn't fail validation) rather than
 * throwing, since dealers' CRMs may only send changed fields.
 */
function mapExternalLeadToZoho(externalPayload, fieldMappings, { excludeSourceFields = [] } = {}) {
  const update = {};
  const excluded = new Set(excludeSourceFields);
  fieldMappings.forEach((mapping) => {
    if (excluded.has(mapping.source_field)) return;
    const value = externalPayload[mapping.target_field];
    if (value !== undefined) {
      update[mapping.source_field] = value;
    }
  });
  return update;
}

// Property names that lead into Object.prototype or a constructor when a
// target is used as a property path. No CRM field is called this.
const RESERVED_TARGET_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Checks dealer field-mapping targets before they are saved and returns the
 * first problem, or null.
 *   - Any CRM: a dot-separated segment named __proto__, prototype or
 *     constructor (RESERVED_SEGMENT).
 *   - `nested` (an adapter that expands "contact.email" into
 *     { contact: { email } }, i.e. Fusion SD): an empty segment
 *     (EMPTY_SEGMENT), or a target that is the parent of another, such as
 *     "contact" and "contact.email" (PARENT_AND_CHILD), since one would
 *     overwrite the other in the nested body.
 */
function findTargetFieldProblem(targets, { nested = false } = {}) {
  const all = targets.map(String);
  for (const target of all) {
    const segments = target.split('.');
    if (segments.some((segment) => RESERVED_TARGET_SEGMENTS.has(segment))) {
      return { targetField: target, reason: 'RESERVED_SEGMENT' };
    }
    if (nested && segments.includes('')) {
      return { targetField: target, reason: 'EMPTY_SEGMENT' };
    }
  }
  if (!nested) return null;

  const targetSet = new Set(all);
  for (const target of all) {
    const segments = target.split('.');
    for (let length = 1; length < segments.length; length += 1) {
      const parent = segments.slice(0, length).join('.');
      if (targetSet.has(parent)) {
        return { targetField: parent, conflictsWith: target, reason: 'PARENT_AND_CHILD' };
      }
    }
  }
  return null;
}

const DIRECTION_ALIASES = Object.freeze({
  ZOHO_TO_EXTERNAL: 'ZOHO_TO_EXTERNAL',
  ZOHO_TO_EXTERNAL_CRM: 'ZOHO_TO_EXTERNAL',
  EXTERNAL_TO_ZOHO: 'EXTERNAL_TO_ZOHO',
  EXTERNAL_CRM_TO_ZOHO: 'EXTERNAL_TO_ZOHO',
});

function normalizedDirection(value) {
  return DIRECTION_ALIASES[String(value || '').trim().toUpperCase()] || '';
}

function mappedCandidates(status, statusMappings, direction) {
  const rows = (statusMappings || []).filter(Boolean);
  const needle = normalizeStatus(status);
  const explicit = rows.filter((row) => normalizedDirection(row.direction) === direction);
  const legacy = rows.filter((row) => !normalizedDirection(row.direction));

  // Directional rows store the source and target in their actual transport
  // direction. This is the shape written by the admin route:
  //   MG -> dealer: source=MG,     target=dealer
  //   dealer -> MG: source=dealer, target=MG
  const explicitMatches = explicit
    .filter((row) => normalizeStatus(row.source_status) === needle)
    .map((row) => ({ row, result: row.target_status }));
  if (explicitMatches.length > 0) return explicitMatches;

  // Backward compatibility for the early schema, where only a forward
  // pair existed and inbound mapping reversed that same pair implicitly.
  const legacyMatches = legacy
    .filter((row) => normalizeStatus(
      direction === 'ZOHO_TO_EXTERNAL' ? row.source_status : row.target_status
    ) === needle)
    .map((row) => ({
      row,
      result: direction === 'ZOHO_TO_EXTERNAL' ? row.target_status : row.source_status,
    }));
  if (legacyMatches.length > 0) return legacyMatches;

  // Some integrations were provisioned with forward rows only even after
  // the direction column was added. Derive the reverse as a final, safe
  // compatibility path, but never let it override an explicit inbound row.
  if (direction === 'EXTERNAL_TO_ZOHO') {
    return rows
      .filter((row) => normalizedDirection(row.direction) === 'ZOHO_TO_EXTERNAL')
      .filter((row) => normalizeStatus(row.target_status) === needle)
      .map((row) => ({ row, result: row.source_status }));
  }

  return [];
}

/**
 * True when an MG status has a dealer -> MG row (e.g. Fusion "Won" -> MG
 * "Contacted") but nothing that maps it MG -> dealer: an inbound-only
 * mapping. There is no dealer value to send for it, so the outbound status
 * field is left out, as for the MG-only workflow states.
 */
function isInboundOnlyStatus(mgStatus, statusMappings) {
  const needle = normalizeStatus(mgStatus);
  const rows = (statusMappings || []).filter(Boolean);
  const mapsOutbound = rows.some((row) => {
    const direction = normalizedDirection(row.direction);
    return (!direction || direction === 'ZOHO_TO_EXTERNAL') && normalizeStatus(row.source_status) === needle;
  });
  const mapsInbound = rows.some((row) =>
    normalizedDirection(row.direction) === 'EXTERNAL_TO_ZOHO' && normalizeStatus(row.target_status) === needle
  );
  return mapsInbound && !mapsOutbound;
}

/**
 * Translates a status using the row's direction. The old implementation
 * ignored `direction` and searched both forward and reverse rows as though
 * every row were MG -> dealer. With duplicated/reversed AU008 rows, query
 * order then decided the answer and valid dealer values could be written
 * back to MG, where Zoho rejected them as INVALID_DATA.
 *
 * @param {Set<string>} [options.validDestinationValues] accepted destination
 *   values. Raw or normalized values are accepted by this function.
 */
function mapStatus(status, statusMappings, direction, options = {}) {
  const normalizedRequestedDirection = normalizedDirection(direction);
  if (!normalizedRequestedDirection) {
    const err = new Error(`Unknown mapping direction "${direction}"`);
    err.code = 'STATUS_MAPPING_NOT_FOUND';
    throw err;
  }

  let candidates = mappedCandidates(
    status,
    statusMappings,
    normalizedRequestedDirection
  );
  if (candidates.length === 0) {
    const err = new Error(`No status mapping found for "${status}" (${normalizedRequestedDirection})`);
    err.code = 'STATUS_MAPPING_NOT_FOUND';
    err.unmappedValue = status;
    throw err;
  }

  const accepted = options.validDestinationValues
    ? new Set(Array.from(options.validDestinationValues, normalizeStatus))
    : null;
  if (accepted && accepted.size > 0) {
    const usable = candidates.filter(({ result }) => accepted.has(normalizeStatus(result)));
    if (usable.length === 0) {
      const attempted = candidates.map(({ result }) => result).join(', ');
      const err = new Error(
        `Status "${status}" (${normalizedRequestedDirection}) maps to "${attempted}", which the destination CRM does not accept`
      );
      err.code = 'STATUS_MAPPING_INVALID_TARGET';
      err.unmappedValue = status;
      err.attemptedValue = attempted;
      throw err;
    }
    candidates = usable;
  }

  const uniqueResults = new Map();
  candidates.forEach(({ result }) => uniqueResults.set(normalizeStatus(result), result));
  if (uniqueResults.size > 1) {
    const attempted = Array.from(uniqueResults.values()).join(', ');
    const err = new Error(
      `Ambiguous status mapping for "${status}" (${normalizedRequestedDirection}): ${attempted}`
    );
    err.code = 'STATUS_MAPPING_AMBIGUOUS';
    err.unmappedValue = status;
    err.attemptedValue = attempted;
    throw err;
  }

  return candidates[0].result;
}

module.exports = {
  parseTriState,
  DERIVED_SOURCE_FIELDS,
  deriveSourceFields,
  splitFullName,
  missingDeliveryMappingFields,
  mapZohoLeadToExternal,
  mapExternalLeadToZoho,
  mapStatus,
  isInboundOnlyStatus,
  findTargetFieldProblem,
  RESERVED_TARGET_SEGMENTS,
};
