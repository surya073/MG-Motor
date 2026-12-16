'use strict';

/**
 * starAutoMappings.js
 * -----------------------------------------------------------------------
 * The default field and status mapping for Star Auto (Melbourne City MG),
 * MG Motor lead exchange API v1.0 (11 Dec 2026; saved as
 * data/melbourneCityMgDocs/Star_Auto_MG_Lead_Exchange_API.pdf), in the stored
 * shape of integration_field_mappings rows. The admin UI's "Load Star Auto
 * default map" buttons (crmConfig/constants.js STAR_AUTO_DEFAULT_FIELD_MAPPINGS /
 * STAR_AUTO_DEFAULT_STATUS_MAPPINGS) mirror it by hand: the two deployables
 * share no code.
 *
 * The body is flat: the 17 agreed lead fields plus mgLeadId (the MG Enquiry ID,
 * as text, as MG confirmed to Star Auto on 16 Dec 2026). The lead_status and
 * enquiry_outcome rows name Star Auto's WEBHOOK fields (status, outcome), so
 * return updates are read through them; starAutoPayload.js sends MG's own
 * values as enquiryStatus / enquiryOutcome on create.
 */

// [MG source field, Star Auto target, data_type, required, note]
const FIELD_PRESET_ROWS = [
  ['enquiry_id', 'mgLeadId', 'string', true, 'MG Enquiry ID, sent as text; Star Auto keys the lead on it with the dealer code'],
  ['lead_department', 'leadDepartment', 'string', false, 'Lead Department (Sales / Service / ...), kept as sent'],
  ['customer_message', 'message', 'string', false, 'Customer Message (Star Auto keeps 2000 characters)'],
  ['nature_of_enquiry', 'natureOfEnquiry', 'string', false, 'Nature of Enquiry, kept as sent'],
  ['email_address', 'email', 'string', true, 'Email (email or mobile is required)'],
  ['mobile_number', 'mobile', 'string', true, 'Mobile (email or mobile is required)'],
  ['accept_privacy_policy', 'privacyPolicyAccepted', 'boolean', true, 'Privacy Policy Accepted; Star Auto requires true'],
  ['receive_marketing_updates', 'receiveMarketingUpdates', 'boolean', false, 'Receive Marketing Updates'],
  ['first_name', 'firstName', 'string', true, 'First Name (required by Star Auto)'],
  ['last_name', 'lastName', 'string', false, 'Last Name'],
  ['postcode', 'postcode', 'string', true, 'Postcode'],
  ['enquiry_model', 'enquiryModel', 'string', false, 'Enquiry Model'],
  ['enquiry_variant', 'enquiryVariant', 'string', false, 'Enquiry Variant'],
  ['enquiry_powertrain', 'enquiryPowertrain', 'string', false, 'Enquiry Powertrain'],
  ['chat_url', 'chatUrl', 'string', false, 'Chat URL (Star Auto links it only when it starts with https)'],
  ['chat_transcript', 'chatTranscript', 'string', false, 'Chat Transcript (Star Auto keeps 100 KB)'],
  // Webhook field names. MG's Enquiry Status / Enquiry Outcome go out as
  // enquiryStatus / enquiryOutcome on create (starAutoPayload.js).
  ['lead_status', 'status', 'string', true, "Enquiry Status; MG's value is sent on create as enquiryStatus, Star Auto's comes back as status"],
  ['enquiry_outcome', 'outcome', 'string', false, "Enquiry Outcome; MG's value is sent on create as enquiryOutcome, Star Auto's comes back as outcome"],
];

const FIELD_PRESET = FIELD_PRESET_ROWS.map(([source_field, target_field, data_type, required, note]) => ({
  source_field, target_field, data_type, required, note,
}));

// Star Auto status (webhook `status`) -> MG Lead_Status. FI Digital proposal in
// data/melbourneCityMgDocs/MG_X_Star_Auto_Field_Status_Mapping.xlsx, awaiting MG
// and Star Auto confirmation. Progress after first contact is Contacted; the
// sale or test drive itself arrives as the webhook `outcome` (Enquiry Outcome).
// "Not qualified" is in the webhook guide's open questions, not yet in Star
// Auto's documented list.
const INBOUND_STATUS_PRESET = Object.freeze([
  { dealer_status: 'New', mg_status: 'Not Contacted' },
  { dealer_status: 'Assigned', mg_status: 'Not Contacted' },
  { dealer_status: 'Contacted', mg_status: 'Contacted' },
  { dealer_status: 'Appointment', mg_status: 'Contacted' },
  { dealer_status: 'Test drive', mg_status: 'Contacted' },
  { dealer_status: 'Quoted', mg_status: 'Contacted' },
  { dealer_status: 'Sold', mg_status: 'Contacted' },
  { dealer_status: 'Delivered', mg_status: 'Contacted' },
  { dealer_status: 'Lost', mg_status: 'Lost Lead' },
  { dealer_status: 'Not qualified', mg_status: 'Not Qualified' },
]);

module.exports = { FIELD_PRESET, INBOUND_STATUS_PRESET };
