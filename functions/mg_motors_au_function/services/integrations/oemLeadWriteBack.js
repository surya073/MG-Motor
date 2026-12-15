'use strict';

/**
 * oemLeadWriteBack.js
 * -----------------------------------------------------------------------
 * What MG writes back onto its own (OEM) lead when a dealer acknowledges or
 * acts on it: the delivery acknowledgement (Lead_Exchanged, Connected_CRM,
 * Outcome Pending), the dealer and middleware ids, and the Leads Exchange
 * Activity dates (First_Action_Date, Test_Drive_Date, Sold_Date). Moved out
 * of crmIntegrationService.js unchanged; it still re-exports the public ones.
 *
 * Happy 1: when a dealer has accepted the lead MG records the dealer
 * acknowledgement and its "Lead Exchanged" checkbox (MG, 28 Oct 2026).
 */

const { TEST_DRIVE_AT, TEST_DRIVE_COMPLETED } = require('./adapters/testDriveDate');
// Connected_CRM (MG Leads Exchange Activity) names the dealer's CRM provider.
const { connectedCrmLabel } = require('./connectedCrmLabel');
const logger = require('../../utils/logger');
const oemCrmService = require('../zohoCrmService');
const { oemReferenceFields } = require('./oemReferenceFields');
const pathPolicy = require('./pathPolicyService');
const { writeLog } = require('./integrationLogService');

// A delivered lead with no outcome yet shows "Outcome Pending" in MG (1 Dec 2026).
// MG's Enquiry_Outcome picklist stores that label as "No Outcome" (read from MG's
// live field metadata). An outcome MG or the dealer already set is never replaced;
// "-None-" and the "(required)" placeholder count as no outcome. A later dealer
// outcome (Test Drive, Retail Order, Lost) still replaces it: "no outcome" is in
// OPEN_ENQUIRY_OUTCOMES and in the Dealer Studio test-drive open set.
const PENDING_ENQUIRY_OUTCOME = 'No Outcome';

const EMPTY_ENQUIRY_OUTCOMES = new Set(['', '-none-', '(required)']);

function isEmptyEnquiryOutcome(value) {
  return EMPTY_ENQUIRY_OUTCOMES.has(String(value ?? '').trim().toLowerCase());
}

/**
 * The fields written to MG's lead when it is delivered to the dealer. With the
 * lead (`leadRow`), an empty Enquiry_Outcome is set to Outcome Pending; without
 * it the outcome is left alone.
 */
function deliveryAcknowledgementFields(integration, leadRow) {
  const connectedCrm = connectedCrmLabel(integration);
  return {
    Lead_Status: 'Not Contacted',
    Lead_Exchanged: true,
    ...(connectedCrm ? { Connected_CRM: connectedCrm } : {}),
    ...(leadRow && isEmptyEnquiryOutcome(leadRow.enquiry_outcome) ? { Enquiry_Outcome: PENDING_ENQUIRY_OUTCOME } : {}),
  };
}

// The same write mirrored onto the local leads row, so MG's next sync sees no
// change and does not send the dealer an update for our own write-back.
function acknowledgedLeadFields(acknowledgement) {
  return {
    lead_status: acknowledgement.Lead_Status,
    ...(acknowledgement.Enquiry_Outcome ? { enquiry_outcome: acknowledgement.Enquiry_Outcome } : {}),
  };
}

// MG's Leads module also holds the dealer's own lead id (Dealer_CRM_ID) and this
// middleware's lead id (Middleware_ID, the ROWID of the lead in the leads table),
// so MG staff can find the same lead on both sides (field names: oemReferenceFields.js).
// Best effort and written apart from the acknowledgement: if MG's field names are
// wrong or the write fails, delivery and the "Lead Exchanged" write-back still stand.
async function stampOemDealerIds(zohoLeadId, externalLeadId, leadRowId) {
  const fields = oemReferenceFields({ dealerCrmId: externalLeadId, middlewareId: leadRowId });
  if (Object.keys(fields).length === 0) return;
  try {
    await oemCrmService.updateOemLead(zohoLeadId, fields);
  } catch (err) {
    logger.error('crmIntegrationService', `Could not write Dealer_CRM_ID / Middleware_ID to MG lead ${zohoLeadId}`, err);
  }
}

// MG's date fields are plain dates; the dealers and MG operate on Australian time.
function mgToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(now);
}

/**
 * Leads Exchange Activity dates, stamped when a dealer's update is applied to MG:
 *  - First_Action_Date: the first real dealer action, a status move or an
 *    enquiry outcome (see isFirstActionUpdate); a plain field edit is not one;
 *  - Test_Drive_Date: when the Enquiry Outcome becomes Test Drive, dated when the
 *    dealer's test drive happened if the webhook said (testDriveAt), else the event day;
 *  - Sold_Date (Closed Date): when the outcome becomes a closing one (see CLOSED_OUTCOMES).
 * Each is written once: skipped if MG already holds a value. Best effort: if MG's
 * record cannot be read, nothing is stamped and the dealer update still applies.
 */
// Closed Date (Sold_Date): the outcome becomes retail (Purchase), on-sold demo, fleet,
// lost or outcome not required; a Lost Lead or Not Qualified status closes the lead
// too, dated the day the status changed (Not Qualified: MG weekly meeting, 15 Dec 2026).
const CLOSED_OUTCOMES = new Set(['purchase', 'retail order', 'on-sold', 'on-sold demo', 'fleet order', 'lost', 'outcome not required']);

const CLOSING_STATUSES = new Set(['Lost Lead', 'Not Qualified']);

// An outcome that is still open records no action (MG Leads.Enquiry_Outcome).
const OPEN_ENQUIRY_OUTCOMES = new Set(['', '-none-', '(required)', 'outcome pending', 'no outcome']);

// First Action Date marks a real dealer action on the lead (MG weekly check-in,
// Nov 2026): a status move such as Contacted, Follow-up or Lost, or an enquiry
// outcome such as Test Drive or Purchase. A plain field edit, such as fixing a
// name, phone number or model, is not an action. Neither is a status that still
// means waiting for the dealer (Not Contacted, Update Pending) or an MG-only one.
function isFirstActionUpdate(internalUpdate) {
  const update = internalUpdate || {};
  const status = String(update.lead_status ?? '').trim();
  const statusAction = status !== ''
    && status.toLowerCase() !== '-none-'
    && !pathPolicy.isWaitingForDealerActionStatus(status)
    && !pathPolicy.isOemOnlyStatus(status);
  const outcomeAction = !OPEN_ENQUIRY_OUTCOMES.has(String(update.enquiry_outcome ?? '').trim().toLowerCase());
  return statusAction || outcomeAction;
}

// MG's Test Drive Date: the day (in Australian time) the dealer's test drive
// happened, when the webhook carried it and it is not in the future; else null.
function testDriveDay(testDriveAt, now) {
  if (!(testDriveAt instanceof Date) || Number.isNaN(testDriveAt.getTime())) return null;
  if (testDriveAt.getTime() > now.getTime() + 24 * 60 * 60 * 1000) return null;
  return mgToday(testDriveAt);
}

/**
 * Dealer Studio re-posts the whole cluster, so a Completed test drive keeps arriving
 * after the lead became an order (or Lost), when nothing else in the post changes MG.
 * MG's Test Drive Date is then filled on its own, once, when it is still empty and
 * the drive says when it happened (a re-post's own time is not the drive's day).
 * Returns null when there is nothing to write. Never fails the webhook.
 */
async function stampTestDriveDateOnly(catalystApp, {
  integration, mapping, externalLeadId, externalRecord, existingLeadRow, requestReference, zohoCrmService,
}) {
  if (integration.crm_type !== 'DEALER_STUDIO' || externalRecord?.[TEST_DRIVE_COMPLETED] !== true) return null;
  // An open outcome would have taken Test Drive itself (and its date) on the normal path.
  if (OPEN_ENQUIRY_OUTCOMES.has(String(existingLeadRow?.enquiry_outcome ?? '').trim().toLowerCase())) return null;
  const driveDay = testDriveDay(pathPolicy.parseTimestamp(externalRecord[TEST_DRIVE_AT]), new Date());
  if (!driveDay) return null;
  try {
    const [record] = await zohoCrmService.fetchOemLeadsByIds([mapping.zoho_lead_id]);
    if (!record || record.Test_Drive_Date) return null;
    const write = { Test_Drive_Date: driveDay };
    const changes = [testDriveDateChange(driveDay)];
    const aligned = firstActionFromTestDrive(record, write, mgToday());
    if (aligned) {
      write.First_Action_Date = aligned.First_Action_Date;
      changes.push(aligned.change);
    }
    await zohoCrmService.updateOemLead(mapping.zoho_lead_id, write);
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'SUCCESS',
      request_reference: requestReference,
      field_changes: JSON.stringify(changes),
    }, { scenarioCode: 'Happy 5', leadRow: existingLeadRow });
    return { ok: true, reason: 'TEST_DRIVE_DATE_UPDATED', zohoLeadId: mapping.zoho_lead_id };
  } catch (err) {
    logger.error('crmIntegrationService', `Could not fill the Test Drive Date for lead ${mapping.zoho_lead_id}`, err);
    return null;
  }
}

// The lead timeline entry for a Test Drive Date the dealer's test drive filled in.
function testDriveDateChange(day) {
  return { field: 'test_drive_date', from: '', to: day, source: 'DEALER_STUDIO_TEST_DRIVE' };
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * First Action Date is never later than the Test Drive Date (MG weekly meeting,
 * 15 Dec 2026): a test drive means the dealer had already contacted the customer,
 * even when the dealer recorded it in their CRM days later (test drive 18 Nov,
 * first CRM update 25 Nov -> First Action 18 Nov). `record` is MG's lead as it
 * stands, `fields` what this update writes. Returns the First_Action_Date to write
 * and the timeline entry, or null when nothing changes. A test drive dated after
 * today (a booking) never moves it.
 */
function firstActionFromTestDrive(record, fields, today) {
  const testDrive = String(fields.Test_Drive_Date || record?.Test_Drive_Date || '').slice(0, 10);
  if (!PLAIN_DATE.test(testDrive) || testDrive > today) return null;
  const current = String(fields.First_Action_Date || record?.First_Action_Date || '').slice(0, 10);
  if (PLAIN_DATE.test(current) && current <= testDrive) return null;
  return {
    First_Action_Date: testDrive,
    change: {
      field: 'first_action_date',
      from: String(record?.First_Action_Date || '').slice(0, 10),
      to: testDrive,
      source: 'TEST_DRIVE_DATE',
      note: current ? `test drive on ${testDrive} was before the recorded first action (${current})` : `first action is the test drive on ${testDrive}`,
    },
  };
}

async function leadActivityDateFields(crmService, zohoLeadId, internalUpdate, now = new Date(), { testDriveAt = null, firstActionAt = null, testDriveCompleted = false, timeline = null } = {}) {
  const firstAction = isFirstActionUpdate(internalUpdate);
  const outcome = String(internalUpdate?.enquiry_outcome || '').trim().toLowerCase();
  // A Dealer Studio post with a Completed test drive dates it even when its outcome
  // is a sale (Retail Order) or the drive's outcome could not move MG backwards.
  const testDrive = outcome === 'test drive' || testDriveCompleted === true;
  const closed = CLOSED_OUTCOMES.has(outcome) || CLOSING_STATUSES.has(internalUpdate?.lead_status);
  if (!firstAction && !testDrive && !closed) return {};
  try {
    const [record] = await crmService.fetchOemLeadsByIds([zohoLeadId]);
    if (!record) return {};
    const today = mgToday(now);
    const fields = {
      // A dealer activity dates the first action by when it happened (testDriveDay's
      // rules: a readable time not in the future), else the event day.
      ...(firstAction && !record.First_Action_Date ? { First_Action_Date: testDriveDay(firstActionAt, now) || today } : {}),
      ...(testDrive && !record.Test_Drive_Date ? { Test_Drive_Date: testDriveDay(testDriveAt, now) || today } : {}),
      ...(closed && !record.Sold_Date ? { Sold_Date: today } : {}),
    };
    // Only when this update writes a date anyway: a test drive earlier than the
    // first action moves the First Action Date back to it.
    if (Object.keys(fields).length > 0) {
      const aligned = firstActionFromTestDrive(record, fields, mgToday(new Date(Math.max(now.getTime(), Date.now()))));
      if (aligned) {
        fields.First_Action_Date = aligned.First_Action_Date;
        if (Array.isArray(timeline)) timeline.push(aligned.change);
      }
    }
    return fields;
  } catch (err) {
    logger.error('crmIntegrationService', `Could not read activity dates for lead ${zohoLeadId}; not stamped`, err);
    return {};
  }
}

module.exports = {
  PENDING_ENQUIRY_OUTCOME,
  EMPTY_ENQUIRY_OUTCOMES,
  isEmptyEnquiryOutcome,
  deliveryAcknowledgementFields,
  acknowledgedLeadFields,
  stampOemDealerIds,
  mgToday,
  CLOSED_OUTCOMES,
  CLOSING_STATUSES,
  OPEN_ENQUIRY_OUTCOMES,
  isFirstActionUpdate,
  testDriveDay,
  stampTestDriveDateOnly,
  testDriveDateChange,
  firstActionFromTestDrive,
  leadActivityDateFields,
};
