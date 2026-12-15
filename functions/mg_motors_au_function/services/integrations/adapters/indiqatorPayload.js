'use strict';

const crypto = require('crypto');
const leadMappingService = require('../leadMappingService');

/**
 * indiqatorPayload.js
 * -----------------------------------------------------------------------
 * Outbound shaping for Indiqator / LeadDriver (crm_type = INDIQATOR), applied by
 * outboundPayloadBuilder after the generic field mapping. Field NAMES stay in
 * the dealer's field mappings (indiqatorMappings.js holds the default set); this
 * module owns what a mapping cannot express. The dealer's sellerIdentifier is
 * added by indiqatorAdapter from the integration's Indiqator department.
 *
 * CONTRACT - LeadDriver Leads API v1 (https://api.public.ramp.indiqator.com.au/docs/,
 * saved as data/indiqatorDocs/Indiqator_API_Documentation.pdf), CreateLeadCommand:
 *   - identifier (required, UUIDv4) is the idempotency key. It is derived from
 *     MG's lead id (crm_record_id), so a retry of the same MG lead is answered
 *     ALREADY_PROCESSED instead of creating a second lead.
 *   - enquiryType (required) from MG's Nature of Enquiry / Lead Department;
 *     a Test Drive is an APPOINTMENT with a TEST_DRIVE_APPT appointment.
 *   - enquirySource (required, max 30) is fixed: MG is the manufacturer.
 *   - customerInformation.firstName (required) and at least one contact method
 *     ({ type: Email | MobilePhone | HomePhone | WorkPhone, value }) are
 *     required. Mapped as customerInformation.contactMethods.<Type> and turned
 *     into the array here.
 *   - vehicleOfInterest: make is always MG, vehicleType New, powerTrainType one
 *     of Ice / Phev / Bev / Hev (anything else is left out).
 *   - Indiqator has no consent fields: MG's marketing opt-in and privacy
 *     acceptance, with the enquiry details it has no field for, go to
 *     additionalInformation (label -> text, shown on the enquiry).
 *   - Indiqator owns lead progress, so no MG status is ever sent.
 * The result is still flat; indiqatorAdapter nests dotted keys.
 */

const ENQUIRY_SOURCE = 'Manufacturer';
const VEHICLE_MAKE = 'MG';
const VEHICLE_TYPE = 'New';
const CONTACT_PREFIX = 'customerInformation.contactMethods.';
const CONTACT_TYPES = Object.freeze(['Email', 'MobilePhone', 'HomePhone', 'WorkPhone']);
const CONTACT_MAX = Object.freeze({ Email: 200, MobilePhone: 20, HomePhone: 20, WorkPhone: 20 });
const ENQUIRY_TYPES = Object.freeze(['GENERAL', 'VEHICLE', 'APPOINTMENT', 'FINANCE', 'VALUATION', 'SERVICE', 'TRADE_IN_OFFER']);
const STATES = Object.freeze(['NSW', 'VIC', 'QLD', 'SA', 'WA', 'ACT', 'TAS', 'NT']);

// Keys a dealer mapping might produce that Indiqator must never receive from MG:
// the seller comes from the dealer's department, progress is Indiqator's.
const KEYS_NEVER_SENT = Object.freeze(['status', 'leadStatus', 'sellerIdentifier', 'identifier', 'enquirySource']);

// Max lengths from CreateLeadCommand / CustomerInformation / VehicleOfInterest.
const MAX_LENGTH = Object.freeze({
  externalEnquiryId: 50,
  enquirySourceUrl: 500,
  campaignName: 255,
  'customerInformation.firstName': 50,
  'customerInformation.lastName': 50,
  'customerInformation.addressLine1': 50,
  'customerInformation.addressLine2': 50,
  'customerInformation.suburb': 50,
  'customerInformation.postcode': 6,
  'customerInformation.businessName': 150,
  'customerInformation.preferredContactTime': 200,
  'vehicleOfInterest.make': 50,
  'vehicleOfInterest.model': 50,
  'vehicleOfInterest.variant': 150,
  'vehicleOfInterest.badge': 150,
});

// [MG field, label] shown on the Indiqator enquiry, in this order. Only with a value.
const ADDITIONAL_DETAILS = Object.freeze([
  ['enquiry_id', 'MG Enquiry ID'],
  ['nature_of_enquiry', 'Nature of Enquiry'],
  ['lead_department', 'Lead Department'],
  ['enquiry_variant', 'Variant'],
  ['enquiry_powertrain', 'Powertrain'],
]);
const CONSENT_DETAILS = Object.freeze([
  ['receive_marketing_updates', 'Marketing Opt-in'],
  ['accept_privacy_policy', 'Privacy Policy Accepted'],
]);

function fail(message) {
  const err = new Error(message);
  err.code = 'FIELD_MAPPING_INVALID';
  return err;
}

function norm(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && (value.trim() === '' || value.trim() === '-None-'));
}

/**
 * The CreateLeadCommand identifier for an MG lead: a UUIDv4-shaped value derived
 * from MG's lead id, the same every time, so Indiqator dedupes retries.
 */
function requestIdentifier(mgLeadId) {
  const bytes = crypto.createHash('sha256').update(`mg-lead-exchange:indiqator:${mgLeadId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Indiqator enquiry type for an MG lead. */
function enquiryTypeFor(leadRow) {
  const nature = norm(leadRow?.nature_of_enquiry);
  const department = norm(leadRow?.lead_department);
  if (nature === 'test drive') return 'APPOINTMENT';
  if (nature.includes('finance')) return 'FINANCE';
  if (nature.includes('trade')) return 'TRADE_IN_OFFER';
  if (department === 'service' || nature.includes('service')) return 'SERVICE';
  if (nature === 'product enquiry' || !isBlank(leadRow?.enquiry_model)) return 'VEHICLE';
  return 'GENERAL';
}

/** MG powertrain text -> Indiqator PowerTrainType, or undefined when unclear. */
function powerTrainFor(value) {
  const text = norm(value);
  if (!text) return undefined;
  if (/plug|phev/.test(text)) return 'Phev';
  if (/\bbev\b|\bev\b|electric/.test(text)) return 'Bev';
  if (/hybrid|\bhev\b/.test(text)) return 'Hev';
  if (/petrol|diesel|\bice\b|combustion/.test(text)) return 'Ice';
  return undefined;
}

function yesNo(value) {
  const parsed = leadMappingService.parseTriState(value);
  if (parsed === undefined) return undefined;
  return parsed ? 'Yes' : 'No';
}

function additionalInformation(leadRow) {
  const info = {};
  ADDITIONAL_DETAILS.forEach(([field, label]) => {
    const value = leadRow?.[field];
    if (!isBlank(value)) info[label] = String(value).trim().slice(0, 1000);
  });
  CONSENT_DETAILS.forEach(([field, label]) => {
    const value = yesNo(leadRow?.[field]);
    if (value) info[label] = value;
  });
  return info;
}

/**
 * @param {object} payload - flat output of mapZohoLeadToExternal
 * @param {object} leadRow - the MG lead (internal field names)
 * @param {object[]} fieldMappings - the dealer's integration_field_mappings rows
 * @returns {object} a new flat payload; the input is not modified
 */
function applyIndiqatorPayloadRules(payload, leadRow, fieldMappings = []) {
  const out = { ...payload };
  const targetOf = (sourceField) => fieldMappings.find((m) => m.source_field === sourceField)?.target_field;

  KEYS_NEVER_SENT.forEach((key) => { delete out[key]; });
  const statusTarget = targetOf('lead_status');
  if (statusTarget) delete out[statusTarget];
  // The raw Nature of Enquiry text is not an Indiqator field: it decides enquiryType.
  const natureTarget = targetOf('nature_of_enquiry');
  if (natureTarget && natureTarget !== 'enquiryType') delete out[natureTarget];

  const mgLeadId = String(leadRow?.crm_record_id ?? '').trim();
  if (!mgLeadId) throw fail('Indiqator needs the MG lead id to build the request identifier');
  out.identifier = requestIdentifier(mgLeadId);
  out.enquirySource = ENQUIRY_SOURCE;
  out.enquiryType = ENQUIRY_TYPES.includes(out.enquiryType) ? out.enquiryType : enquiryTypeFor(leadRow);
  if (out.enquiryType === 'APPOINTMENT') {
    out['appointment.type'] = 'TEST_DRIVE_APPT';
    out['appointment.subject'] = 'Test Drive';
  }

  // Contact methods: customerInformation.contactMethods.<Type> -> [{ type, value }].
  const contactMethods = [];
  Object.keys(out).filter((key) => key.startsWith(CONTACT_PREFIX)).forEach((key) => {
    const type = key.slice(CONTACT_PREFIX.length);
    const value = String(out[key] ?? '').trim();
    delete out[key];
    if (!CONTACT_TYPES.includes(type) || !value) return;
    if (value.length > CONTACT_MAX[type]) return;
    if (!contactMethods.some((m) => m.type === type && m.value === value)) contactMethods.push({ type, value });
  });
  if (contactMethods.length === 0) throw fail('Indiqator needs at least one contact method (email or phone)');
  out['customerInformation.contactMethods'] = contactMethods;

  // firstName is required: a lead with only a surname sends it as the first name.
  if (isBlank(out['customerInformation.firstName'])) {
    if (isBlank(out['customerInformation.lastName'])) throw fail('Indiqator needs the customer first name');
    out['customerInformation.firstName'] = out['customerInformation.lastName'];
    delete out['customerInformation.lastName'];
  }
  const state = String(out['customerInformation.state'] ?? '').trim().toUpperCase();
  if (state && STATES.includes(state)) out['customerInformation.state'] = state;
  else delete out['customerInformation.state'];

  // Vehicle: every MG lead is a new MG.
  const powerTrain = powerTrainFor(out['vehicleOfInterest.powerTrainType']);
  if (powerTrain) out['vehicleOfInterest.powerTrainType'] = powerTrain;
  else delete out['vehicleOfInterest.powerTrainType'];
  if (Object.keys(out).some((key) => key.startsWith('vehicleOfInterest.') && !isBlank(out[key]))) {
    out['vehicleOfInterest.make'] = VEHICLE_MAKE;
    out['vehicleOfInterest.vehicleType'] = VEHICLE_TYPE;
  }

  const info = { ...additionalInformation(leadRow) };
  if (Object.keys(info).length) out.additionalInformation = info;
  else delete out.additionalInformation;

  Object.keys(out).forEach((key) => {
    if (isBlank(out[key])) { delete out[key]; return; }
    if (typeof out[key] === 'string') {
      out[key] = out[key].trim();
      if (MAX_LENGTH[key]) out[key] = out[key].slice(0, MAX_LENGTH[key]);
    }
  });
  return out;
}

module.exports = {
  ENQUIRY_SOURCE,
  applyIndiqatorPayloadRules,
  enquiryTypeFor,
  powerTrainFor,
  requestIdentifier,
};
