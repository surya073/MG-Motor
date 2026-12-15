'use strict';

/**
 * indiqatorMappings.js
 * -----------------------------------------------------------------------
 * The default field mapping for Indiqator / LeadDriver (Leads API v1
 * CreateLeadCommand), in the stored shape of integration_field_mappings rows.
 * The admin UI's "Load Indiqator default map" button (crmConfig/constants.js
 * INDIQATOR_DEFAULT_FIELD_MAPPINGS) mirrors it by hand: the two deployables
 * share no code.
 *
 * Dotted targets become nested objects when the request is built
 * (indiqatorAdapter via nestDottedKeys). customerInformation.contactMethods.<Type>
 * targets become the contactMethods array (indiqatorPayload.js). Fixed values
 * (identifier, enquirySource, make, vehicleType, additionalInformation) and the
 * dealer's sellerIdentifier are set by indiqatorPayload.js and indiqatorAdapter.js.
 */

// [MG source field, Indiqator target, data_type, required, note]
const FIELD_PRESET_ROWS = [
  ['first_name', 'customerInformation.firstName', 'string', true, 'First Name (required by Indiqator)'],
  ['last_name', 'customerInformation.lastName', 'string', false, 'Last Name'],
  ['email_address', 'customerInformation.contactMethods.Email', 'string', true, 'Email, sent as a contact method'],
  ['mobile_number', 'customerInformation.contactMethods.MobilePhone', 'string', true, 'Mobile, sent as a contact method'],
  ['postcode', 'customerInformation.postcode', 'string', true, 'Postcode (max 6)'],
  ['customer_message', 'comments', 'string', false, 'Customer Message'],
  ['enquiry_model', 'vehicleOfInterest.model', 'string', false, 'Model of interest (make is sent as MG)'],
  ['enquiry_variant', 'vehicleOfInterest.variant', 'string', false, 'Variant'],
  ['enquiry_powertrain', 'vehicleOfInterest.powerTrainType', 'string', false, 'Powertrain, sent as Ice / Phev / Bev / Hev'],
  ['enquiry_id', 'externalEnquiryId', 'string', true, 'MG Enquiry ID'],
  ['nature_of_enquiry', 'enquiryType', 'string', true, 'Nature of Enquiry; decides the enquiry type (Test Drive -> APPOINTMENT)'],
  // Never sent: Indiqator owns lead progress. Kept so the status can be read
  // back once Indiqator's lead-update webhook is connected.
  ['lead_status', 'status', 'string', true, 'Lead status; comes back from Indiqator only'],
];

const FIELD_PRESET = FIELD_PRESET_ROWS.map(([source_field, target_field, data_type, required, note]) => ({
  source_field, target_field, data_type, required, note,
}));

module.exports = { FIELD_PRESET };
