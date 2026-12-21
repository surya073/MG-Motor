'use strict';

/**
 * digitalDealerMappings.js
 * -----------------------------------------------------------------------
 * The default field and status mapping for Digital Dealer (Metis CRM; first
 * dealers Tamworth MG, Darwin MG, Townsville MG and Burdekin MG), from
 * Digital Dealer's "Lead API for MG Lead Exchange" v1.0 and their answers in
 * the requirements workbook (both 19 Dec 2026, data/digitalDealerDocs/), in
 * the stored shape of integration_field_mappings rows. The admin UI's "Load
 * Digital Dealer default map" buttons (crmConfig/constants.js
 * DIGITAL_DEALER_DEFAULT_FIELD_MAPPINGS / DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS)
 * mirror it by hand: the two deployables share no code.
 *
 * Digital Dealer asked for "the Lead Exchange record as Lead Exchange holds
 * it" and maps the names at its end, so the targets are MG's own Zoho API
 * names (their create example uses exactly these), plus mgLeadId (the MG
 * Enquiry ID, as text). dealerId (MG's dealer code) is added by the adapter
 * from the connection. The lead_status and enquiry_outcome rows name Digital
 * Dealer's WEBHOOK fields (status, outcome): Metis sets its own stage (New) on
 * create and takes no MG status or outcome, so neither is sent.
 */

// [MG source field, Digital Dealer target, data_type, required, note]
const FIELD_PRESET_ROWS = [
  ['enquiry_id', 'mgLeadId', 'string', true, 'MG Enquiry ID, sent as text; Digital Dealer keys the lead on it (resends never duplicate)'],
  ['lead_department', 'Lead_Department', 'string', false, 'Lead Department (Sales = New vehicle, Service, Parts, others = General at Metis)'],
  ['customer_message', 'Message', 'string', false, 'Customer Message (2000 characters)'],
  ['nature_of_enquiry', 'Nature_of_enquiry', 'string', false, 'Nature of Enquiry (Test Drive, Product Enquiry, Finance Enquiry)'],
  ['email_address', 'Email', 'string', true, 'Email (email or mobile is required)'],
  ['mobile_number', 'Mobile', 'string', true, 'Mobile (email or mobile is required; stored as +61 at Metis)'],
  ['accept_privacy_policy', 'Accept_Privacy_Polic', 'boolean', true, 'Accept Privacy Policy (true / false)'],
  ['receive_marketing_updates', 'Receive_Offers_Updates', 'boolean', false, 'Receive Marketing Updates (true / false)'],
  ['first_name', 'First_Name', 'string', true, 'First Name (required by Digital Dealer)'],
  ['last_name', 'Last_Name', 'string', false, 'Last Name'],
  ['postcode', 'Postcode', 'string', true, 'Postcode'],
  ['enquiry_model', 'Enquiry_Model', 'string', false, 'Enquiry Model'],
  ['enquiry_variant', 'Variant', 'string', false, 'Enquiry Variant'],
  ['enquiry_powertrain', 'Enquiry_Powertrain', 'string', false, 'Enquiry Powertrain (value list still to confirm with MG)'],
  ['chat_url', 'Chat_URL', 'string', false, 'Chat URL, kept with the lead (create only)'],
  ['chat_transcript', 'Chat_Transcript', 'string', false, 'Chat Transcript, kept with the lead (create only)'],
  // Webhook field names, read on the way back; never sent (Metis sets New).
  ['lead_status', 'status', 'string', true, "Enquiry Status; not sent (Metis sets New); the Metis stage comes back as status"],
  ['enquiry_outcome', 'outcome', 'string', false, 'Enquiry Outcome; not sent; the Metis outcome comes back as outcome'],
];

const FIELD_PRESET = FIELD_PRESET_ROWS.map(([source_field, target_field, data_type, required, note]) => ({
  source_field, target_field, data_type, required, note,
}));

// Metis stage (webhook `status`) -> MG Lead_Status, as Digital Dealer filled in
// the workbook's Status Mapping sheet (19 Dec 2026), awaiting MG confirmation.
// Stage names are exactly as Metis sends them, with an em dash. "Over and out"
// is lost but not final (a manager can still confirm it or reopen the lead), so
// it stays Contacted rather than MG's final Lost, as Digital Dealer suggested.
// The sale / test drive itself comes back as the webhook `outcome`.
const INBOUND_STATUS_PRESET = Object.freeze([
  { dealer_status: 'New', mg_status: 'Not Contacted' },
  { dealer_status: 'Progressing', mg_status: 'Contacted' },
  { dealer_status: 'Requires approval', mg_status: 'Contacted' },
  { dealer_status: 'Sold \u2014 awaiting delivery', mg_status: 'Contacted' },
  { dealer_status: 'Delivered', mg_status: 'Contacted' },
  { dealer_status: 'Over and out', mg_status: 'Contacted' },
  { dealer_status: 'Confirmed over and out', mg_status: 'Lost Lead' },
  { dealer_status: 'Not workable', mg_status: 'Not Qualified' },
  { dealer_status: 'Not workable \u2014 no contact', mg_status: 'Dropped' },
  { dealer_status: 'Lost opportunity', mg_status: 'Lost Lead' },
]);

module.exports = { FIELD_PRESET, INBOUND_STATUS_PRESET };
