/**
 * constants.js
 * -----------------------------------------------------------------------
 * Fixed data for the Dealer CRM configuration page: auth types, HTTP methods,
 * MG's field list, CRM labels, and each CRM's default field / status mappings.
 * No React, no I/O.
 */

const AUTH_TYPES = [
  { value: "API_KEY", label: "API Key" },
  { value: "BEARER_TOKEN", label: "Bearer Token" },
  { value: "BASIC_AUTH", label: "Basic Auth" },
  { value: "OAUTH2", label: "OAuth 2.0" },
  { value: "CUSTOM_HEADER", label: "Custom Header" },
];

const HTTP_METHODS = [
  { value: "POST", label: "POST" },
  { value: "PUT", label: "PUT" },
  { value: "PATCH", label: "PATCH" },
];

const OUR_FIELDS = [
  "dealer_code",
  "customer_name",
  "mobile_number",
  "email_address",
  "vehicle_model",
  "lead_source",
  "lead_status",
  "assigned_date",
  "last_status_update",
  "dealer_remarks",
  "crm_record_id",
  "next_followup_date",
  "enquiry_status",
  "nature_of_enquiry",
  "purchase_classification",
  "enquiry_outcome",
  "lead_department",
  "franchise",
  "enquiry_id",
  "customer_message",
  "accept_privacy_policy",
  "receive_marketing_updates",
  "postcode",
  "unit_suite",
  "enquiry_model",
  "enquiry_variant",
  "enquiry_powertrain",
  "chat_transcript",
  "chat_url",
  "vehicle_make",
  "lead_owner_email",
  "dealer_rejected_reason",
  // Computed when a lead is sent, not stored (backend leadMappingService
  // deriveSourceFields). Fusion shows these enum values on its own lists.
  "enquiry_channel",
  "lead_origin",
  // Stored when LEAD_NAME_PARTS=true; until then first_name is the full name.
  "first_name",
  "last_name",
];

const DERIVED_FIELD_LABELS = {
  enquiry_channel: "Enquiry channel: Internet, Phone or Walk In, from Lead Source (enquiry_channel)",
  lead_origin: "Lead origin: always Manufacturer Lead (lead_origin)",
  first_name: "First name, or the full name until name parts are stored (first_name)",
  last_name: "Last name, once name parts are stored (last_name)",
};

function humanizeFieldName(field) {
  return field
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

const OUR_FIELD_OPTIONS = [
  { value: "", label: "Select field…" },
  ...OUR_FIELDS.map((f) => ({ value: f, label: DERIVED_FIELD_LABELS[f] || `${humanizeFieldName(f)} (${f})` })),
];

const CONNECTED_STATUSES = ["ACTIVE", "CONNECTED"];

const CRM_TYPE_LABELS = {
  GENERIC_REST: "Generic REST",
  ZOHO_CRM: "Zoho CRM",
  FUSION_SD: "Fusion SD",
  DEALER_STUDIO: "Dealer Studio",
  AUTOPLAY: "AutoPlay",
  INDIQATOR: "Indiqator",
  STAR_AUTO: "Star Auto",
  DIGITAL_DEALER: "Digital Dealer",
};

const PAGE_SIZE_OPTIONS = [5, 10, 25, 50];

const MASKED_CREDENTIAL_PLACEHOLDER = "••••••••••••";

const DEFAULT_FIELD_MAPPINGS = [
  { source_field: "enquiry_id", target_field: "", data_type: "string", required: true },
  { source_field: "customer_name", target_field: "", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "", data_type: "string", required: true },
  { source_field: "email_address", target_field: "", data_type: "string", required: true },
  { source_field: "postcode", target_field: "", data_type: "string", required: true },
  { source_field: "vehicle_model", target_field: "", data_type: "string", required: true },
  { source_field: "enquiry_variant", target_field: "", data_type: "string", required: false },
  { source_field: "nature_of_enquiry", target_field: "", data_type: "string", required: true },
  { source_field: "lead_source", target_field: "", data_type: "string", required: true },
  { source_field: "dealer_code", target_field: "", data_type: "string", required: true },
  { source_field: "accept_privacy_policy", target_field: "", data_type: "boolean", required: true },
  { source_field: "receive_marketing_updates", target_field: "", data_type: "boolean", required: false },
  { source_field: "lead_status", target_field: "", data_type: "string", required: true },
  { source_field: "enquiry_outcome", target_field: "", data_type: "string", required: false },
  { source_field: "purchase_classification", target_field: "", data_type: "string", required: false },
  { source_field: "last_status_update", target_field: "", data_type: "datetime", required: false },
  { source_field: "next_followup_date", target_field: "", data_type: "datetime", required: false },
  { source_field: "dealer_rejected_reason", target_field: "", data_type: "string", required: false },
];

const DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "" },
  { source_status: "Follow-up 1", target_status: "" },
  { source_status: "Follow-up 2", target_status: "" },
  { source_status: "Contacted", target_status: "" },
  { source_status: "Contact in Future", target_status: "" },
  { source_status: "Not Qualified", target_status: "" },
  { source_status: "Dropped", target_status: "" },
  { source_status: "Lost", target_status: "" },
  { source_status: "Attempted to Contact", target_status: "" },
  { source_status: "Junk Lead", target_status: "" },
  { source_status: "Lost Lead", target_status: "" },
  { source_status: "Pre-Qualified", target_status: "" },
];

// Verified against both live Zoho picklists on 23 Sep 2026 and aligned to
// the register. Saving these rows also creates the reverse dealer -> MG rows;
// e.g. Received / Acknowledged maps back to MG Not Contacted.
const AU008_VERIFIED_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "Received / Acknowledged" },
  { source_status: "Follow-up 1", target_status: "Follow-up 1 / In progress" },
  { source_status: "Follow-up 2", target_status: "Follow-up 2" },
  { source_status: "Contacted", target_status: "Contacted" },
  { source_status: "Contact in Future", target_status: "Nurture / Future" },
  { source_status: "Not Qualified", target_status: "Not Qualified" },
  { source_status: "Dropped", target_status: "Dropped" },
  { source_status: "Lost", target_status: "Lost (final)" },
  { source_status: "Attempted to Contact", target_status: "Attempted to Contact" },
  { source_status: "Junk Lead", target_status: "Junk Lead" },
  { source_status: "Lost Lead", target_status: "Lost Lead" },
  { source_status: "Pre-Qualified", target_status: "Pre-Qualified" },
];

// Fusion AMS-Pro Lead API (data/lead-api-mg-motors-openapi.yaml). Dotted
// targets are expanded into the nested body by fusionSdAdapter. Fusion only
// displays Enquiry Type, Origin and Source when the value is on the dealer's
// list (Fusion, 13 Oct 2026), so enquiry type comes from the computed
// enquiry_channel (Internet / Phone / Walk In), origin is always
// "Manufacturer Lead", and Source is MG's Nature of Enquiry. Fusion routes by
// the dealer's credentials and needs no dealer code, so campaign is not sent.
// `privacy` is an ignored key that only satisfies MG's mandatory mapping
// (Fusion records digital consent itself). Marketing consent goes to
// marketingOptinEmail (D1 I7). First and last name go separately once the
// backend stores them (LEAD_NAME_PARTS); until then the full name is sent as
// the first name, as before. Mirrored in fusionDerivedFields.test.js.
const FUSION_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "enquiry_id", target_field: "refID", data_type: "string", required: true },
  { source_field: "first_name", target_field: "contact.firstName", data_type: "string", required: false },
  { source_field: "last_name", target_field: "contact.lastName", data_type: "string", required: false },
  { source_field: "mobile_number", target_field: "contact.phone", data_type: "string", required: true },
  { source_field: "email_address", target_field: "contact.email", data_type: "string", required: true },
  { source_field: "postcode", target_field: "contact.areaCode", data_type: "string", required: true },
  { source_field: "vehicle_model", target_field: "requirement.model", data_type: "string", required: true },
  { source_field: "enquiry_channel", target_field: "enquiryType", data_type: "string", required: true },
  { source_field: "lead_origin", target_field: "origin", data_type: "string", required: true },
  { source_field: "nature_of_enquiry", target_field: "leadSource", data_type: "string", required: true },
  { source_field: "accept_privacy_policy", target_field: "privacy", data_type: "boolean", required: true },
  { source_field: "lead_status", target_field: "enquiryStatus", data_type: "string", required: true },
  { source_field: "receive_marketing_updates", target_field: "contact.marketingOptinEmail", data_type: "boolean", required: false },
  { source_field: "dealer_rejected_reason", target_field: "lostReason", data_type: "string", required: false },
];

// Fusion's enquiryStatus accepts Open, Won, Delivered, Lost, Prospect Lost
// (and sends pendingLost, read as Lost).
// MG's D1 workbook map, extended to every MG status (Q1, 13 Oct 2026). Many
// MG statuses go out as one Fusion status, so all but one per Fusion status
// are outbound only; the two-way rows decide what a Fusion status means when
// it comes back. Fusion Won / Delivered have no row: MG is left unchanged.
// Update Pending, Dealer Unavailable, Unattended Alert and PMA Unassigned are
// MG-only and are never sent. Mirrored in the backend's outboundOnlyStatusMappings.test.js.
const FUSION_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "Open" },
  { source_status: "Follow-up 1", target_status: "Open", outbound_only: true },
  { source_status: "Follow-up 2", target_status: "Open", outbound_only: true },
  { source_status: "Attempted to Contact", target_status: "Open", outbound_only: true },
  { source_status: "Contacted", target_status: "Open", outbound_only: true },
  { source_status: "Contact in Future", target_status: "Open", outbound_only: true },
  { source_status: "Pre-Qualified", target_status: "Open", outbound_only: true },
  { source_status: "Finance Intro", target_status: "Open", outbound_only: true },
  { source_status: "Not Qualified", target_status: "Prospect Lost" },
  { source_status: "Dropped", target_status: "Prospect Lost", outbound_only: true },
  { source_status: "Lost", target_status: "Prospect Lost", outbound_only: true },
  { source_status: "Junk Lead", target_status: "Prospect Lost", outbound_only: true },
  { source_status: "Lost Lead", target_status: "Prospect Lost", outbound_only: true },
  // Inbound only: Fusion Lost comes back as MG "Lost", whose stored value
  // is Lost Lead (MG's picklist, 9 Oct 2026; Q26).
  { source_status: "Lost Lead", target_status: "Lost", inbound_only: true },
  // Fusion "pendingLost" is treated as Lost (MG, 30 Nov 2026): Lost Lead,
  // Enquiry Outcome Lost and the lost reason, the same as Fusion Lost.
  { source_status: "Lost Lead", target_status: "pendingLost", inbound_only: true },
];

// Dealer Studio, confirmed mapping (API mapping update, 2 Nov 2026). Dotted
// targets become nested objects when the lead is sent. The department is sent
// as fields.lead_department and also decides `category` together with Nature of
// Enquiry; `provider`, `source` and the consent booleans are set by the backend.
// Make and Chat URL have no MG source field yet, so they are left out until one
// exists. The status row is read for what Dealer Studio sends back and is never
// sent. Mirrored in the backend's dealerStudioMappings.js.
const DEALER_STUDIO_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "first_name", target_field: "first_name", data_type: "string", required: false },
  { source_field: "last_name", target_field: "last_name", data_type: "string", required: false },
  { source_field: "email_address", target_field: "email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "mobile", data_type: "string", required: true },
  { source_field: "customer_message", target_field: "message", data_type: "string", required: false },
  { source_field: "nature_of_enquiry", target_field: "category", data_type: "string", required: true },
  { source_field: "postcode", target_field: "address_attributes.postcode", data_type: "string", required: true },
  { source_field: "receive_marketing_updates", target_field: "opt_in", data_type: "boolean", required: false },
  { source_field: "accept_privacy_policy", target_field: "fields.privacy_policy_accepted", data_type: "boolean", required: true },
  { source_field: "lead_department", target_field: "fields.lead_department", data_type: "string", required: true },
  { source_field: "vehicle_make", target_field: "fields.make", data_type: "string", required: false },
  { source_field: "enquiry_model", target_field: "fields.model", data_type: "string", required: false },
  { source_field: "enquiry_variant", target_field: "fields.vehicle_badge", data_type: "string", required: false },
  { source_field: "enquiry_powertrain", target_field: "fields.powertrain", data_type: "string", required: false },
  { source_field: "chat_url", target_field: "fields.chat_url", data_type: "string", required: false },
  { source_field: "chat_transcript", target_field: "chat_transcript", data_type: "array", required: false },
  { source_field: "enquiry_id", target_field: "provider_id", data_type: "string", required: true },
  { source_field: "dealer_code", target_field: "dealer_code", data_type: "string", required: true },
  { source_field: "lead_status", target_field: "status", data_type: "string", required: true },
];

// Dealer Studio owns the enquiry status, so every row is inbound only: the
// webhook's status type comes back as the MG status. converted and delivered
// are left out until MG decides what they mean (they are held for review).
const DEALER_STUDIO_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "new", inbound_only: true },
  { source_status: "Contacted", target_status: "working", inbound_only: true },
  { source_status: "Lost Lead", target_status: "lost", inbound_only: true },
  { source_status: "Not Qualified", target_status: "invalid", inbound_only: true },
];

// AutoPlay (AutoPlay.Api 1.0.0 CreateLeadRequest). Dotted targets become nested
// objects when the lead is sent. uniqueIdentifier (MG's lead id), origin "Api"
// and the dealer's AutoPlay dealer / yard / source / campaign ids are added by
// the backend; Nature of Enquiry decides the campaign (only Test Drive has one
// so far). AutoPlay owns lead progress, so no status is mapped. Mirrored in the
// backend's autoPlayMappings.js.
const AUTOPLAY_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "first_name", target_field: "contact.firstName", data_type: "string", required: false },
  { source_field: "last_name", target_field: "contact.lastName", data_type: "string", required: false },
  { source_field: "email_address", target_field: "contact.email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "contact.mobile", data_type: "string", required: true },
  { source_field: "postcode", target_field: "contact.postcode", data_type: "string", required: true },
  { source_field: "receive_marketing_updates", target_field: "contact.optIn", data_type: "boolean", required: false },
  { source_field: "accept_privacy_policy", target_field: "privacyPolicyAccepted", data_type: "boolean", required: true },
  { source_field: "customer_message", target_field: "comments", data_type: "string", required: false },
  { source_field: "enquiry_model", target_field: "vehicle.model", data_type: "string", required: false },
  { source_field: "enquiry_id", target_field: "integrationRef", data_type: "string", required: true },
  { source_field: "nature_of_enquiry", target_field: "campaignId", data_type: "string", required: true },
  { source_field: "lead_status", target_field: "progressName", data_type: "string", required: true },
];

// AutoPlay owns lead progress, so every row is inbound only: AutoPlay's progress
// stage comes back as the MG status. The 13 stages AutoPlay returns for its dealers,
// as in data/autoplayDocs/MG_X_AutoPlay_Field_Status_Mapping.xlsx (sheet 3).
// Mirrored in the backend's autoPlayMappings.js INBOUND_STATUS_PRESET.
const AUTOPLAY_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "Awaiting Action", inbound_only: true },
  { source_status: "Contacted", target_status: "Email Sent", inbound_only: true },
  { source_status: "Contacted", target_status: "Phone Call Made", inbound_only: true },
  { source_status: "Contacted", target_status: "Meet & Qualify", inbound_only: true },
  { source_status: "Contacted", target_status: "Test Drive", inbound_only: true },
  { source_status: "Contacted", target_status: "Trade In Valuation/Appraisal", inbound_only: true },
  { source_status: "Contacted", target_status: "Present Deal", inbound_only: true },
  { source_status: "Contacted", target_status: "Finance", inbound_only: true },
  { source_status: "Contacted", target_status: "Sold", inbound_only: true },
  { source_status: "Contacted", target_status: "Delivered", inbound_only: true },
  { source_status: "Follow-up 1", target_status: "Follow Up/Referral", inbound_only: true },
  { source_status: "Contacted", target_status: "Closed - Won", inbound_only: true },
  { source_status: "Lost Lead", target_status: "Closed - Lost", inbound_only: true },
];

const AUTOPLAY_BASE_URL = "https://api.autoplayauto.com";

// Indiqator / LeadDriver (Leads API v1 CreateLeadCommand). Dotted targets become
// nested objects; customerInformation.contactMethods.<Type> becomes the contact
// methods list. The request identifier, enquiry source, MG make and the dealer's
// seller (from its Indiqator department) are added by the backend; Nature of
// Enquiry decides the enquiry type (Test Drive -> APPOINTMENT). Indiqator owns
// lead progress and has no update API, so no status is sent. Mirrored in the
// backend's indiqatorMappings.js.
const INDIQATOR_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "first_name", target_field: "customerInformation.firstName", data_type: "string", required: true },
  { source_field: "last_name", target_field: "customerInformation.lastName", data_type: "string", required: false },
  { source_field: "email_address", target_field: "customerInformation.contactMethods.Email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "customerInformation.contactMethods.MobilePhone", data_type: "string", required: true },
  { source_field: "postcode", target_field: "customerInformation.postcode", data_type: "string", required: true },
  { source_field: "customer_message", target_field: "comments", data_type: "string", required: false },
  { source_field: "enquiry_model", target_field: "vehicleOfInterest.model", data_type: "string", required: false },
  { source_field: "enquiry_variant", target_field: "vehicleOfInterest.variant", data_type: "string", required: false },
  { source_field: "enquiry_powertrain", target_field: "vehicleOfInterest.powerTrainType", data_type: "string", required: false },
  { source_field: "enquiry_id", target_field: "externalEnquiryId", data_type: "string", required: true },
  { source_field: "nature_of_enquiry", target_field: "enquiryType", data_type: "string", required: true },
  { source_field: "lead_status", target_field: "status", data_type: "string", required: true },
];

const INDIQATOR_BASE_URL = "https://api.public.ramp.indiqator.com.au";

// Star Auto (Melbourne City MG), MG Motor lead exchange API v1.0. Flat body: the
// 17 agreed lead fields plus mgLeadId (the MG Enquiry ID, as text). The
// lead_status / enquiry_outcome rows name Star Auto's webhook fields (status,
// outcome); MG's own values go on create as enquiryStatus / enquiryOutcome
// (backend starAutoPayload.js). Mirrored in the backend's starAutoMappings.js.
const STAR_AUTO_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "enquiry_id", target_field: "mgLeadId", data_type: "string", required: true },
  { source_field: "lead_department", target_field: "leadDepartment", data_type: "string", required: false },
  { source_field: "customer_message", target_field: "message", data_type: "string", required: false },
  { source_field: "nature_of_enquiry", target_field: "natureOfEnquiry", data_type: "string", required: false },
  { source_field: "email_address", target_field: "email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "mobile", data_type: "string", required: true },
  { source_field: "accept_privacy_policy", target_field: "privacyPolicyAccepted", data_type: "boolean", required: true },
  { source_field: "receive_marketing_updates", target_field: "receiveMarketingUpdates", data_type: "boolean", required: false },
  { source_field: "first_name", target_field: "firstName", data_type: "string", required: true },
  { source_field: "last_name", target_field: "lastName", data_type: "string", required: false },
  { source_field: "postcode", target_field: "postcode", data_type: "string", required: true },
  { source_field: "enquiry_model", target_field: "enquiryModel", data_type: "string", required: false },
  { source_field: "enquiry_variant", target_field: "enquiryVariant", data_type: "string", required: false },
  { source_field: "enquiry_powertrain", target_field: "enquiryPowertrain", data_type: "string", required: false },
  { source_field: "chat_url", target_field: "chatUrl", data_type: "string", required: false },
  { source_field: "chat_transcript", target_field: "chatTranscript", data_type: "string", required: false },
  { source_field: "lead_status", target_field: "status", data_type: "string", required: true },
  { source_field: "enquiry_outcome", target_field: "outcome", data_type: "string", required: false },
];

// Star Auto owns lead progress: its status comes back as the MG status (inbound
// only). FI Digital proposal in data/melbourneCityMgDocs/
// MG_X_Star_Auto_Field_Status_Mapping.xlsx, awaiting confirmation. Mirrored in the
// backend's starAutoMappings.js INBOUND_STATUS_PRESET.
const STAR_AUTO_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "New", inbound_only: true },
  { source_status: "Not Contacted", target_status: "Assigned", inbound_only: true },
  { source_status: "Contacted", target_status: "Contacted", inbound_only: true },
  { source_status: "Contacted", target_status: "Appointment", inbound_only: true },
  { source_status: "Contacted", target_status: "Test drive", inbound_only: true },
  { source_status: "Contacted", target_status: "Quoted", inbound_only: true },
  { source_status: "Contacted", target_status: "Sold", inbound_only: true },
  { source_status: "Contacted", target_status: "Delivered", inbound_only: true },
  { source_status: "Lost Lead", target_status: "Lost", inbound_only: true },
  { source_status: "Not Qualified", target_status: "Not qualified", inbound_only: true },
];

const STAR_AUTO_BASE_URL = "https://portal.starauto.com.au";
const STAR_AUTO_STAGING_BASE_URL = "https://mgcheckin-staging.contact-feraler.workers.dev";
const STAR_AUTO_CREATE_PATH = "/api/v1/partners/mg-motor/dealers/{dealerCode}/leads";
// Star Auto keys updates by MG's Enquiry ID; the backend builds this from the create path.
const STAR_AUTO_UPDATE_PATH = "/api/v1/partners/mg-motor/dealers/{dealerCode}/leads/{mgLeadId}";

// Digital Dealer (Metis CRM), Lead API for MG Lead Exchange v1.0 (19 Dec 2026).
// Digital Dealer takes the Lead Exchange record under MG's own Zoho names and
// maps them at its end, plus mgLeadId (the MG Enquiry ID, as text); dealerId
// (MG's dealer code) is added by the backend from the connection. The
// lead_status / enquiry_outcome rows name Digital Dealer's webhook fields
// (status, outcome) and are never sent. Mirrored in the backend's
// digitalDealerMappings.js.
const DIGITAL_DEALER_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "enquiry_id", target_field: "mgLeadId", data_type: "string", required: true },
  { source_field: "lead_department", target_field: "Lead_Department", data_type: "string", required: false },
  { source_field: "customer_message", target_field: "Message", data_type: "string", required: false },
  { source_field: "nature_of_enquiry", target_field: "Nature_of_enquiry", data_type: "string", required: false },
  { source_field: "email_address", target_field: "Email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "Mobile", data_type: "string", required: true },
  { source_field: "accept_privacy_policy", target_field: "Accept_Privacy_Polic", data_type: "boolean", required: true },
  { source_field: "receive_marketing_updates", target_field: "Receive_Offers_Updates", data_type: "boolean", required: false },
  { source_field: "first_name", target_field: "First_Name", data_type: "string", required: true },
  { source_field: "last_name", target_field: "Last_Name", data_type: "string", required: false },
  { source_field: "postcode", target_field: "Postcode", data_type: "string", required: true },
  { source_field: "enquiry_model", target_field: "Enquiry_Model", data_type: "string", required: false },
  { source_field: "enquiry_variant", target_field: "Variant", data_type: "string", required: false },
  { source_field: "enquiry_powertrain", target_field: "Enquiry_Powertrain", data_type: "string", required: false },
  { source_field: "chat_url", target_field: "Chat_URL", data_type: "string", required: false },
  { source_field: "chat_transcript", target_field: "Chat_Transcript", data_type: "string", required: false },
  { source_field: "lead_status", target_field: "status", data_type: "string", required: true },
  { source_field: "enquiry_outcome", target_field: "outcome", data_type: "string", required: false },
];

// Metis stage -> MG status (inbound only), as Digital Dealer filled in the
// workbook's Status Mapping sheet (19 Dec 2026), awaiting MG confirmation.
// "Over and out" is not final at Metis, so it stays Contacted. Mirrored in the
// backend's digitalDealerMappings.js INBOUND_STATUS_PRESET.
const DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "New", inbound_only: true },
  { source_status: "Contacted", target_status: "Progressing", inbound_only: true },
  { source_status: "Contacted", target_status: "Requires approval", inbound_only: true },
  { source_status: "Contacted", target_status: "Sold \u2014 awaiting delivery", inbound_only: true },
  { source_status: "Contacted", target_status: "Delivered", inbound_only: true },
  { source_status: "Contacted", target_status: "Over and out", inbound_only: true },
  { source_status: "Lost Lead", target_status: "Confirmed over and out", inbound_only: true },
  { source_status: "Not Qualified", target_status: "Not workable", inbound_only: true },
  { source_status: "Dropped", target_status: "Not workable \u2014 no contact", inbound_only: true },
  { source_status: "Lost Lead", target_status: "Lost opportunity", inbound_only: true },
];

// Digital Dealer issues its base URL with the API key, so there is no default.
const DIGITAL_DEALER_CREATE_PATH = "/api/v1/leads/ingest";
// Updates are keyed by MG's Enquiry ID; the backend builds this path itself.
const DIGITAL_DEALER_UPDATE_PATH = "/api/v1/leads/reference/{mgLeadId}";

const EMPTY_CONFIG = {
  integration_type: "PORTAL",
  crm_type: "GENERIC_REST",
  crm_name: "",
  base_url: "",
  auth_type: "BEARER_TOKEN",
  create_lead_endpoint: "/api/leads",
  update_lead_endpoint: "/api/leads/{externalLeadId}",
  http_method: "POST",
  update_http_method: "PUT",
  oauth_accounts_domain: "",
  webhook_enabled: true,
  status: "NOT_CONFIGURED",
};

const CRM_LABELS_FULL = {
  GENERIC_REST: "Generic REST API",
  ZOHO_CRM: "Zoho CRM (dealer's own account)",
  FUSION_SD: "Fusion SD",
  DEALER_STUDIO: "Dealer Studio",
  AUTOPLAY: "AutoPlay",
  INDIQATOR: "Indiqator (LeadDriver)",
  STAR_AUTO: "Star Auto",
  DIGITAL_DEALER: "Digital Dealer (Metis CRM)",
};

const OWN_AUTH_TYPES = ["ZOHO_CRM", "FUSION_SD", "DEALER_STUDIO", "AUTOPLAY", "INDIQATOR"];

export {
  AUTH_TYPES,
  HTTP_METHODS,
  OUR_FIELDS,
  DERIVED_FIELD_LABELS,
  humanizeFieldName,
  OUR_FIELD_OPTIONS,
  CONNECTED_STATUSES,
  CRM_TYPE_LABELS,
  PAGE_SIZE_OPTIONS,
  MASKED_CREDENTIAL_PLACEHOLDER,
  DEFAULT_FIELD_MAPPINGS,
  DEFAULT_STATUS_MAPPINGS,
  AU008_VERIFIED_STATUS_MAPPINGS,
  FUSION_DEFAULT_FIELD_MAPPINGS,
  FUSION_DEFAULT_STATUS_MAPPINGS,
  DEALER_STUDIO_DEFAULT_FIELD_MAPPINGS,
  DEALER_STUDIO_DEFAULT_STATUS_MAPPINGS,
  AUTOPLAY_DEFAULT_FIELD_MAPPINGS,
  AUTOPLAY_DEFAULT_STATUS_MAPPINGS,
  AUTOPLAY_BASE_URL,
  INDIQATOR_DEFAULT_FIELD_MAPPINGS,
  INDIQATOR_BASE_URL,
  STAR_AUTO_DEFAULT_FIELD_MAPPINGS,
  STAR_AUTO_DEFAULT_STATUS_MAPPINGS,
  STAR_AUTO_BASE_URL,
  STAR_AUTO_STAGING_BASE_URL,
  STAR_AUTO_CREATE_PATH,
  STAR_AUTO_UPDATE_PATH,
  DIGITAL_DEALER_DEFAULT_FIELD_MAPPINGS,
  DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS,
  DIGITAL_DEALER_CREATE_PATH,
  DIGITAL_DEALER_UPDATE_PATH,
  EMPTY_CONFIG,
  CRM_LABELS_FULL,
  OWN_AUTH_TYPES,
};
