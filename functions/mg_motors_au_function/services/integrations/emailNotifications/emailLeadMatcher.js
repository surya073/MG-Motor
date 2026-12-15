'use strict';

/**
 * emailLeadMatcher.js
 * -----------------------------------------------------------------------
 * Finds the MG lead one email notification is about, in the middleware's leads
 * table, strongest identifier first, always within the notifying dealer:
 *
 *   1. MG_RECORD_ID   - MG's record id (crm_record_id) quoted in the email
 *   2. ENQUIRY_ID     - MG's enquiry number (MGENQ...), if the CRM shows it back
 *   3. EMAIL          - the customer's email address
 *   4. MOBILE         - the customer's mobile, compared as Australian digits
 *
 * An identifier that matches more than one lead at the dealer is AMBIGUOUS and is
 * never guessed between (a customer can have two enquiries); a weaker identifier is
 * not tried after an ambiguous stronger one, so a lead is never matched on less than
 * the email offered. Read-only.
 */

const { LEADS_TABLE, safeQuoteForZcql } = require('../integrationTables');

const MG_RECORD_ID = /^\d{15,20}$/;
const ENQUIRY_ID = /^MGENQ\d+$/i;

// 0412 345 678, +61 412 345 678, 61412345678 -> 0412345678
function australianMobile(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('61') && digits.length === 11) digits = `0${digits.slice(2)}`;
  if (digits.length === 9 && digits.startsWith('4')) digits = `0${digits}`;
  return /^0\d{9}$/.test(digits) ? digits : null;
}

const LEAD_COLUMNS = 'ROWID, crm_record_id, enquiry_id, customer_name, dealer_code, lead_status, enquiry_outcome, email_address, mobile_number, receive_marketing_updates, accept_privacy_policy, last_status_update, assigned_date';

async function leadsWhere(catalystApp, dealerCode, condition, limit = 20) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ${LEAD_COLUMNS} FROM ${LEADS_TABLE} WHERE dealer_code = '${safeQuoteForZcql(dealerCode)}' AND ${condition} LIMIT 0, ${limit}`
  );
  return rows.map((row) => row[LEADS_TABLE] || row);
}

function result(method, leads) {
  if (leads.length === 1) return { status: 'MATCHED', method, lead: leads[0] };
  if (leads.length > 1) return { status: 'AMBIGUOUS', method, candidates: leads.map((l) => l.crm_record_id) };
  return null;
}

/**
 * @param {object} notification from emailTemplateParser
 * @param {string} dealerCode the dealer whose inbox received the email
 * @returns {Promise<{status:'MATCHED'|'AMBIGUOUS'|'UNMATCHED', method?, lead?, candidates?}>}
 */
async function matchLead(catalystApp, notification, dealerCode) {
  const reference = String(notification.reference || '').trim();
  const enquiryId = String(notification.enquiryId || (ENQUIRY_ID.test(reference) ? reference : '')).trim().toUpperCase();
  const recordId = MG_RECORD_ID.test(reference) ? reference : null;

  if (recordId) {
    const hit = result('MG_RECORD_ID', await leadsWhere(catalystApp, dealerCode, `crm_record_id = '${safeQuoteForZcql(recordId)}'`));
    if (hit) return hit;
  }
  if (ENQUIRY_ID.test(enquiryId)) {
    const hit = result('ENQUIRY_ID', await leadsWhere(catalystApp, dealerCode, `enquiry_id = '${safeQuoteForZcql(enquiryId)}'`));
    if (hit) return hit;
  }
  const email = String(notification.email || '').trim().toLowerCase();
  if (email.includes('@')) {
    const leads = (await leadsWhere(catalystApp, dealerCode, `email_address = '${safeQuoteForZcql(email)}'`));
    const hit = result('EMAIL', leads);
    if (hit) return hit;
  }
  const mobile = australianMobile(notification.mobile);
  if (mobile) {
    // Stored mobiles vary in spacing ("0412 345 678", "+61412345678"): the last 3
    // digits are unbroken in every form, so narrow by them and compare in full.
    const leads = (await leadsWhere(catalystApp, dealerCode, `mobile_number LIKE '*${mobile.slice(-3)}'`, 200))
      .filter((lead) => australianMobile(lead.mobile_number) === mobile);
    const hit = result('MOBILE', leads);
    if (hit) return hit;
  }
  return { status: 'UNMATCHED' };
}

module.exports = { matchLead, australianMobile };
