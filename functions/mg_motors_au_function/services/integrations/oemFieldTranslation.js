'use strict';

/**
 * oemFieldTranslation.js
 * -----------------------------------------------------------------------
 * Translates internal (leads-table) field names into MG Zoho CRM API field
 * names for writes back to the OEM lead, including Fusion's lost reason
 * mapping. See VERIFIED-CRM-FACTS.md for which fields exist. No I/O. Moved
 * out of crmIntegrationService.js unchanged.
 */

/**
 * Internal field name -> Zoho CRM API field name, for the ONE direction
 * that actually touches zohoCrmService.updateOemLead(). This is
 * separate from admin-configurable integration_field_mappings (which
 * maps internal <-> external dealer CRM) — this map is fixed, since our
 * own `leads` table shape and Zoho's OEM_Leads API field names are both
 * fixed by leadSyncService.js / zohoCrmService.js, not admin-configurable.
 */
const INTERNAL_FIELD_TO_ZOHO_API_FIELD = {
  dealer_code: 'Franchise_Code',
  // customer_name is deliberately ABSENT — it is a derived field, not a
  // real one. fetchOemLeads reads First_Name/Last_Name and
  // mapCrmRecordToLeadRow joins them; there is no Customer_Name field on
  // MG's Leads module, so the previous `customer_name: 'Customer_Name'`
  // entry wrote to a field that does not exist and is never read back.
  // toZohoApiFields() splits it into First_Name/Last_Name instead.
  mobile_number: 'Mobile',
  email_address: 'Email',
  vehicle_model: 'Enquiry_Model',
  lead_source: 'Lead_Source',
  lead_status: 'Lead_Status',
  // dealer_remarks is deliberately ABSENT — verified against live CRM
  // field metadata, MG's Leads module has no Dealer_Remarks field. Zoho
  // ignores unknown names on READ but REJECTS them on write, so the old
  // entry turned any dealer remarks update into a hard Unhappy 4.
  // Needs an MG mapping decision ('Description' is the natural home)
  // before it can be re-enabled.
  // enquiry_status is deliberately ABSENT — MG OEM's "Enquiry Status" is
  // Lead_Status, already written via lead_status above.
  nature_of_enquiry: 'Nature_of_enquiry',
  purchase_classification: 'Purchase_Classification',
  enquiry_outcome: 'Enquiry_Outcome',
  lead_department: 'Lead_Department',
  franchise: 'Franchise',
  // enquiry_id is deliberately ABSENT — Enq_ID is an Auto Number (read-only).
  customer_message: 'Message',
  accept_privacy_policy: 'Accept_Privacy_Polic',
  receive_marketing_updates: 'Receive_Offers_Updates',
  postcode: 'Postcode',
  unit_suite: 'Unit_Suite',
  enquiry_model: 'Enquiry_Model',
  enquiry_variant: 'Variant',
  enquiry_powertrain: 'Enquiry_Powertrain',
  chat_transcript: 'Chat_Trascript',
  // dealer_rejected_reason is deliberately ABSENT — the MG OEM Leads module has
  // no Dealer_Rejected_Reason field and Zoho rejects unknown names on write.
};

// Fusion's lost reason and sub-reason (28 Oct 2026), carried on the translated
// record under a key no field mapping can name.
const FUSION_LOST_DETAIL = '__fusionLost';

// Fusion lost reasons (dealer list, e.g. "Bought-Private") onto MG's
// Reason_for_Lost picklist; anything else is Other. Fusion's own wording, with
// the sub-reason, always goes to Reason_For_Loss_Other so nothing is lost.
const FUSION_LOST_REASON_TO_MG = Object.freeze({
  'bought another brand': 'Bought Other Make',
  'bought from another dealer': 'Bought Elsewhere',
  'bought private': 'Bought Elsewhere',
  'trade value': 'Trade-In',
});

// Shared by Fusion SD and Dealer Studio. Dealer Studio's translator supplies the
// MG picklist value (`mgReason`), its own label (`dealerLabel`) and clean text
// (`verbatim`, so a comment's hyphens are not turned into spaces).
function fusionLostReasonFields(lost) {
  if (!lost || !lost.reason) return {};
  const words = lost.verbatim
    ? (value) => String(value).replace(/\s+/g, ' ').trim()
    : (value) => String(value).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const reason = words(lost.reason);
  const fields = {
    Reason_for_Lost: lost.mgReason || FUSION_LOST_REASON_TO_MG[reason.toLowerCase()] || 'Other',
    Reason_For_Loss_Other: `Dealer (${lost.dealerLabel || 'Fusion'}): ${reason}${lost.subReason ? ` / ${words(lost.subReason)}` : ''}`.slice(0, 2000),
  };
  const at = lost.at ? new Date(lost.at) : null;
  if (at && !Number.isNaN(at.getTime())) {
    // The dealer's date (Australia), not UTC.
    fields.Lost_Date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(at);
  }
  return fields;
}

// The lost reason on the lead's timeline / integration log: what Fusion sent
// and what MG received.
function lostReasonChange(lost, mgFields) {
  return {
    field: 'lost_reason',
    to: mgFields.Reason_for_Lost,
    raw_dealer_value: [lost.reason, lost.subReason].filter(Boolean).join(' / '),
    mg_text: mgFields.Reason_For_Loss_Other,
    lost_date: mgFields.Lost_Date || null,
  };
}

function toZohoApiFields(internalFieldsObject) {
  const zohoFields = {};
  Object.entries(internalFieldsObject).forEach(([key, value]) => {
    if (key === 'customer_name') {
      // MG's Leads module stores the name as First_Name + Last_Name.
      // Last_Name is mandatory in Zoho, so a single-token name goes
      // there rather than into First_Name.
      const parts = String(value || '').trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return;
      if (parts.length === 1) {
        zohoFields.Last_Name = parts[0];
      } else {
        zohoFields.First_Name = parts[0];
        zohoFields.Last_Name = parts.slice(1).join(' ');
      }
      return;
    }
    const zohoKey = INTERNAL_FIELD_TO_ZOHO_API_FIELD[key];
    if (zohoKey) zohoFields[zohoKey] = value;
  });
  return zohoFields;
}

/**
 * Internal field names we can actually persist to MG's CRM. Anything
 * outside this set must NOT be written to our local `leads` mirror
 * either: a value that lives locally but not in Zoho makes the next
 * syncLeads() run see a phantom change, which re-pushes to the dealer
 * and restarts the echo loop this release exists to kill.
 */
function isZohoWritableInternalField(key) {
  return key === 'customer_name' || Boolean(INTERNAL_FIELD_TO_ZOHO_API_FIELD[key]);
}

module.exports = {
  INTERNAL_FIELD_TO_ZOHO_API_FIELD,
  FUSION_LOST_DETAIL,
  FUSION_LOST_REASON_TO_MG,
  fusionLostReasonFields,
  lostReasonChange,
  toZohoApiFields,
  isZohoWritableInternalField,
};
