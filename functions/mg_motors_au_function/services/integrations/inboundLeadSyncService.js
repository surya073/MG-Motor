'use strict';

/**
 * inboundLeadSyncService.js
 * -----------------------------------------------------------------------
 * Inbound sync, dealer CRM -> MG: receives a dealer's webhook (Fusion SD,
 * Dealer Studio, Zoho CRM dealers), resolves it to an MG lead, applies the
 * dealer's status / outcome / field changes to MG's Zoho lead under field
 * ownership rules, and replays held events (Unhappy 4 / 7 / 9). Outbound
 * sync (MG -> dealer) stays in crmIntegrationService.js, which re-exports the
 * public functions here so existing callers keep working. Moved unchanged.
 */

const {
  DEFAULT_OUTCOME_TARGET: DEALER_STUDIO_OUTCOME_TARGET, RETAIL_ORDER_OUTCOME: DEALER_STUDIO_SALE_OUTCOME,
  dropFormattingOnlyChanges, isOurProvider, mayApplyTestDriveOutcome, translateDealerStudioWebhook,
} = require('./adapters/dealerStudioInbound');
const {
  FUSION_LOST_DETAIL, fusionLostReasonFields, isZohoWritableInternalField, lostReasonChange, toZohoApiFields,
} = require('./oemFieldTranslation');
const { LEADS_TABLE, LEAD_INTEGRATIONS_TABLE, WEBHOOK_EVENTS_TABLE, INTEGRATION_LOGS_TABLE, safeQuoteForZcql } = require('./integrationTables');
const { TEST_DRIVE_AT, TEST_DRIVE_COMPLETED } = require('./adapters/testDriveDate');
const { buildLeadChangeNotification } = require('../leadChangeNotificationService');
const { buildOutboundPayload } = require('./outboundPayloadBuilder');
const crmAdapterFactory = require('./crmAdapterFactory');
const crypto = require('crypto');
const dealerActivityFollowUp = require('./dealerActivityFollowUp');
const dealerStudioHeldUpdates = require('./dealerStudioHeldUpdates');
const dealerStatusService = require('./dealerStatusService');
const { findDealerByCode, getFieldMappings, getStatusMappings } = require('./integrationRepository');
const integrationAuthService = require('./integrationAuthService');
const {
  isDealerStudioActivityFollowUpEnabled, isFusionInboundV2Enabled, isInboundStaleEventGuardEnabled,
  isKeepOutboundRetryOnInboundEnabled,
} = require('../../config/env');
const { leadActivityDateFields, stampTestDriveDateOnly, testDriveDateChange } = require('./oemLeadWriteBack');
const { isRepeatedNameEcho } = require('./customerNameEcho');
const leadActivityService = require('./leadActivityService');
const leadFingerprintService = require('./leadFingerprintService');
const leadMappingService = require('./leadMappingService');
const logger = require('../../utils/logger');
const { markWebhookEventStatus, usesInboundEventStore } = require('./webhookEventStore');
const { notifyAdmins } = require('../notificationService');
const oemCrmService = require('../zohoCrmService');
const outboundSyncClaimService = require('./outboundSyncClaimService');
const { parseProjectDateTime } = require('../../utils/projectTime');
const pathPolicy = require('./pathPolicyService');
const sentPayloadSnapshot = require('./sentPayloadSnapshot');
const { toCatalystDateTime } = require('../../utils/dateFormat');
const { translateFusionWebhook } = require('./adapters/fusionSdInbound');
const { withCrmApiLimit } = require('./crmApiConcurrencyLimiter');
const { writeLog } = require('./integrationLogService');
const {
  extractAffectedFieldNames, handleConsentMismatch, integrationUnavailable, markMappingHeld, readCurrentIntegration,
  resolveConsentValue, retireObsoleteMapping, stampDealerActionClock,
} = require('./leadIntegrationState');

/**
 * ============================================================
 * INBOUND: External CRM webhook -> Zoho (via zohoCrmService.updateOemLead)
 * ============================================================
 */
/**
 * ============================================================
 * INBOUND: External CRM webhook -> Zoho (via zohoCrmService.updateOemLead)
 * ============================================================
 * Dispatches to a Zoho-notification-shaped handler when the dealer's
 * own CRM is itself Zoho CRM — that payload shape (`ids` + `affected_fields`,
 * no actual values) is fundamentally different from a generic REST CRM's
 * webhook (flat object with real field values), so it can't share the
 * single-record resolution logic below. Everything AFTER a record is
 * resolved (mapping, status sync, write-back, logging) is identical
 * for both, and lives in processResolvedInboundLead().
 */
/**
 * The dealer lead id and the flat record the shared inbound path maps, from a
 * (non-Zoho) webhook body. Fusion SD posts a flat body keyed by lead_id, and
 * only its status comes back to MG (Batch 5, Q16; FUSION_INBOUND_V2 only).
 * `hasStatus` is false only for a Fusion body without a status.
 */
function resolveInboundRecord(integration, externalPayload, fieldMappings) {
  if (integration.crm_type === 'FUSION_SD' && isFusionInboundV2Enabled()) {
    const translated = translateFusionWebhook(externalPayload, fieldMappings);
    const record = translated.lost
      ? { ...translated.record, [FUSION_LOST_DETAIL]: translated.lost }
      : translated.record;
    return {
      externalLeadId: translated.externalLeadId,
      record,
      hasStatus: Object.prototype.hasOwnProperty.call(translated.record, translated.statusTarget),
      hasFieldEdits: translated.fieldTargets.length > 0,
      hasTestDrive: translated.hasTestDrive === true,
      syntheticMappings: translated.syntheticMappings,
    };
  }
  return { externalLeadId: externalPayload.id || externalPayload.leadId, record: externalPayload, hasStatus: true };
}

// Top-level fields of a Fusion body whose name mentions a status and that
// carry a value, other than the ones the translator reads. Names only: the
// values are never logged.
const READ_FUSION_STATUS_FIELDS = new Set(['status', 'enquiryStatus']);

function unreadFusionStatusFields(body, dealerStatusField) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body).filter((key) => /status/i.test(key)
    && !READ_FUSION_STATUS_FIELDS.has(key) && key !== dealerStatusField
    && typeof body[key] === 'string' && body[key].trim() !== '');
}

/**
 * The ids (of those given) that MG holds a lead mapping for, in this
 * integration. One query; ids are quoted for ZCQL.
 */
async function mappedExternalLeadIds(catalystApp, integration, ids) {
  if (ids.length === 0) return [];
  const list = ids.map((id) => `'${safeQuoteForZcql(id)}'`).join(', ');
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT external_crm_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_crm_lead_id IN (${list}) LIMIT 50`
  );
  const found = new Set(rows.map((row) => String(row[LEAD_INTEGRATIONS_TABLE]?.external_crm_lead_id)));
  return ids.filter((id) => found.has(id));
}

/** MG lead ids (crm_record_id) of the dealer's lead ids that MG has a mapping for. */
async function zohoLeadIdsForExternal(catalystApp, integration, externalIds) {
  if (externalIds.length === 0) return [];
  const list = externalIds.map((id) => `'${safeQuoteForZcql(id)}'`).join(', ');
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT zoho_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_crm_lead_id IN (${list}) LIMIT 50`
  );
  return [...new Set(rows.map((row) => row[LEAD_INTEGRATIONS_TABLE]?.zoho_lead_id).filter(Boolean).map(String))];
}

/**
 * Dealer Studio Lead Cluster Webhook (adapters/dealerStudioInbound.js). The
 * body is the whole cluster and most posts carry no status change, so a post
 * without a status is acknowledged and nothing is held. The status belongs to
 * the cluster, so it is applied to every lead of it that MG sent: matched on
 * `leads[].id`, falling back to the cluster id only when none of those match
 * (a cluster id could coincide with another lead's id, so it is not tried
 * alongside them). With no match at all, the first id goes through the shared
 * path, which reports the missing mapping as it does for any dealer.
 */
/**
 * Reconciliation by provider: Dealer Studio echoes the provider name and the
 * provider_id MG sent (the MG Enquiry ID). When none of the cluster's lead ids
 * is one MG stored, the enquiry id finds the MG lead, and so the Dealer Studio
 * lead id it was mapped to. A provider that is not MG's exchange is ignored.
 */
async function leadIdsByProviderId(catalystApp, integration, provider) {
  if (!provider?.providerId || !isOurProvider(provider)) return [];
  const leadRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT crm_record_id FROM ${LEADS_TABLE} WHERE enquiry_id = '${safeQuoteForZcql(provider.providerId)}' AND dealer_code = '${safeQuoteForZcql(integration.dealer_code)}' LIMIT 1`
  );
  const zohoLeadId = leadRows[0]?.[LEADS_TABLE]?.crm_record_id;
  if (!zohoLeadId) return [];
  const mappingRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT external_crm_lead_id FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND zoho_lead_id = '${safeQuoteForZcql(zohoLeadId)}' LIMIT 1`
  );
  const externalId = mappingRows[0]?.[LEAD_INTEGRATIONS_TABLE]?.external_crm_lead_id;
  return externalId ? [String(externalId)] : [];
}

// Most items per list in the test drive log line.
const TEST_DRIVE_LOG_ITEMS = 10;

function dealerStudioTestDriveLogLine(translated, dealerCode) {
  const show = (value) => value || '-';
  const list = (items, format) => {
    const shown = items.slice(0, TEST_DRIVE_LOG_ITEMS).map(format).join('; ');
    return items.length > TEST_DRIVE_LOG_ITEMS ? `${shown}; +${items.length - TEST_DRIVE_LOG_ITEMS} more` : shown;
  };
  const drives = list(translated.testDrives, (d) => `${show(d.status)} out=${show(d.checkedOutAt)} in=${show(d.checkedInAt)}`);
  const appointments = list(translated.appointments, (a) => `${show(a.purpose)}/${show(a.status)} at=${show(a.startsAt)}`);
  return `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${dealerCode}, `
    + `leads ${translated.leadIds.join(',') || '-'}, status_type ${translated.statusType || '-'}): `
    + `${translated.appointments.length} appointment(s) [${appointments}], `
    + `${translated.testDrives.length} test drive(s) [${drives}]`;
}

async function processInboundWebhookForDealerStudio(catalystApp, integration, externalPayload, zohoCrmService) {
  const requestReference = crypto.randomUUID();
  const fieldMappings = await getFieldMappings(catalystApp, integration.ROWID);
  const statusMappings = await getStatusMappings(catalystApp, integration.ROWID);
  const translated = translateDealerStudioWebhook(externalPayload, fieldMappings);
  const candidates = translated.clusterId ? [...translated.leadIds, translated.clusterId] : translated.leadIds;

  if (candidates.length === 0) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Webhook payload carries no lead or cluster id');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }
  if (translated.appointments.length > 0 || translated.testDrives.length > 0) {
    // MG has no field for appointments or test-drive progress; only a Completed
    // test drive comes back (Enquiry Outcome Test Drive and the Test Drive Date).
    // Each one's status and times are logged so a missing Test Drive Date can be
    // traced to what Dealer Studio sent (30 Nov 2026). No customer data.
    logger.info('crmIntegrationService', dealerStudioTestDriveLogLine(translated, integration.dealer_code));
  }
  if (translated.skippedVehicle.length > 0) {
    logger.info(
      'crmIntegrationService',
      `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}): ${translated.skippedVehicle.join(' and ')} not in MG's list, not applied`
    );
  }
  // Activity-based Follow-up 1 / 2: the post's activity list may move a waiting lead
  // on even when it carries no status (dealerActivityFollowUp.js).
  const activitySummary = isDealerStudioActivityFollowUpEnabled() && translated.hasLeadEvents
    ? dealerActivityFollowUp.summarizeActivities(translated.leadEvents) : null;
  const hasUpdate = translated.hasUpdate || activitySummary !== null;

  if (!translated.hasUpdate && !translated.hasLeadEvents) {
    logger.info(
      'crmIntegrationService',
      `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}) has no status, outcome or editable field; nothing to apply to MG`
    );
    return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  }

  let targets = await mappedExternalLeadIds(catalystApp, integration, translated.leadIds);
  if (targets.length === 0 && translated.clusterId) {
    targets = await mappedExternalLeadIds(catalystApp, integration, [translated.clusterId]);
  }
  if (targets.length === 0) targets = await leadIdsByProviderId(catalystApp, integration, translated.provider);

  // The dealer's activity log (calls, SMS, emails, notes) is kept for the portal,
  // against every MG lead of the cluster. Never fails or holds the webhook.
  if (translated.hasLeadEvents && targets.length > 0) {
    await leadActivityService.recordDealerActivities(catalystApp, {
      zohoLeadIds: await zohoLeadIdsForExternal(catalystApp, integration, targets),
      integration,
      events: translated.leadEvents,
      snapshotAt: translated.snapshotAt,
      complete: translated.leadEventsComplete,
    });
  }

  if (!hasUpdate) {
    logger.info(
      'crmIntegrationService',
      `Dealer Studio webhook for cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}) has no status, outcome or editable field; nothing to apply to MG`
    );
    return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  }
  // An activity-only post for a lead MG does not hold has nothing to act on: it is
  // acknowledged, not held as an unknown lead.
  if (targets.length === 0 && !translated.hasUpdate) return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  if (targets.length === 0) targets = [candidates[0]];

  // A completed test drive is an inbound enquiry outcome. It needs a mapping
  // row to travel through the shared path; the dealer's own is used when it has
  // one, else the default (the admin map keeps it off the outbound payload).
  const inboundMappings = [
    ...fieldMappings,
    ...(fieldMappings.some((m) => m.source_field === 'enquiry_outcome')
      ? [] : [{ source_field: 'enquiry_outcome', target_field: translated.outcomeTarget, data_type: 'string', required: false }]),
    // Dealer edits (name, contact, opt-in, model, variant) that have no row in the dealer's own map.
    ...translated.syntheticMappings,
  ];
  const record = {
    ...translated.record,
    ...(translated.lost ? { [FUSION_LOST_DETAIL]: translated.lost } : {}),
    ...(activitySummary ? { [dealerActivityFollowUp.ACTIVITY_FOLLOW_UP]: activitySummary } : {}),
  };

  // A cluster can hold several leads (Dealer Studio groups leads that share a contact
  // detail) but carries ONE set of contact fields: the name, postcode, opt-in and car
  // are those of the latest lead. Status and outcome belong to the cluster and go to
  // every lead in it; the contact fields go only to the lead they belong to (the one
  // MG's enquiry id names in `provider`), or to the only lead there is. With several
  // leads and no way to tell, they are not applied: renaming the others was the bug
  // (11 Nov 2026, "lead 17" written over leads 13, 15 and 16).
  const editKeys = new Set(translated.fieldEdits.map(({ source }) =>
    fieldMappings.find((m) => m.source_field === source)?.target_field || `__ds_${source}`));
  let editOwners = null; // null = every target takes the edits
  if (editKeys.size > 0 && targets.length > 1) {
    const owners = await leadIdsByProviderId(catalystApp, integration, translated.provider);
    editOwners = new Set(owners.filter((id) => targets.includes(id)));
    if (editOwners.size === 0) {
      logger.info(
        'crmIntegrationService',
        `Dealer Studio cluster ${translated.clusterId || 'unknown'} (dealer ${integration.dealer_code}) covers ${targets.length} leads and names no owner: contact field edits not applied`
      );
    }
  }

  const results = [];
  for (const externalLeadId of targets) {
    const leadRecord = { ...record };
    if (editOwners && !editOwners.has(String(externalLeadId))) {
      editKeys.forEach((key) => { delete leadRecord[key]; });
      // Nothing left for this lead (only contact edits were in the post).
      if (!Object.keys(leadRecord).some((key) => key !== 'modified_at')) continue;
    }
    // Dealer Studio never sends a post again, so one that cannot be applied now is kept.
    const heldUpdate = dealerStudioHeldUpdates.trackUpdate(catalystApp, integration, externalLeadId, {
      record: leadRecord,
      syntheticMappings: inboundMappings.slice(fieldMappings.length),
      statusTarget: translated.statusTarget,
      at: translated.snapshotAt,
    });
    let result;
    try {
      result = await processResolvedInboundLead(
        catalystApp, integration, externalLeadId, leadRecord,
        inboundMappings, statusMappings, requestReference, zohoCrmService, null, { heldUpdate }
      );
    } catch (err) {
      await heldUpdate.save();
      throw err;
    }
    // Only protected contact fields differed (Unhappy 6): that is decided, so there is nothing to keep.
    if (result?.held && !result?.terminal && result.reason !== 'OWNERSHIP_CONFLICT') await heldUpdate.save();
    else if (!result?.terminal) await heldUpdate.applied();
    results.push(result);
  }
  if (results.length === 0) return { ok: true, skipped: true, reason: 'CLUSTER_EDITS_NOT_ASSIGNED' };
  if (results.length === 1) return results[0];
  const pending = results.find((result) => result?.held && !result?.terminal);
  return {
    ok: true,
    leads: results.length,
    ...(pending ? { held: true, reason: pending.reason } : {}),
    ...(!pending && results.every((result) => result?.terminal) ? { terminal: true, reason: results[0].reason } : {}),
  };
}

async function processInboundWebhook(catalystApp, integration, externalPayload, zohoCrmService) {
  if (integration.crm_type === 'ZOHO_CRM') {
    return processInboundWebhookForZohoCrm(catalystApp, integration, externalPayload, zohoCrmService);
  }
  if (integration.crm_type === 'DEALER_STUDIO') {
    return processInboundWebhookForDealerStudio(catalystApp, integration, externalPayload, zohoCrmService);
  }

  const requestReference = crypto.randomUUID();
  const fieldMappings = await getFieldMappings(catalystApp, integration.ROWID);
  const statusMappings = await getStatusMappings(catalystApp, integration.ROWID);

  const { externalLeadId, record: externalRecord, hasStatus, hasFieldEdits, hasTestDrive, syntheticMappings = [] } = resolveInboundRecord(integration, externalPayload, fieldMappings);
  if (externalLeadId && !hasStatus && !hasFieldEdits && !hasTestDrive) {
    // A status-like field we do not read (28 Oct 2026: Fusion renamed
    // `status` to `enquiryStatus` and five updates were acknowledged unread).
    // Raised as a mapping failure so it is noticed the same day; the stored
    // event keeps the field, so it can be replayed once the reader is fixed.
    const statusTarget = fieldMappings.find((m) => m.source_field === 'lead_status')?.target_field;
    const unreadStatusFields = unreadFusionStatusFields(externalPayload, statusTarget);
    if (unreadStatusFields.length > 0) {
      // Held, not acknowledged as done: the event stays PENDING and the lead
      // mapping HELD, like an unmapped status, so it is not counted as applied.
      const heldMappingRows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_crm_lead_id = '${safeQuoteForZcql(externalLeadId)}' LIMIT 1`
      );
      const heldMapping = heldMappingRows[0]?.[LEAD_INTEGRATIONS_TABLE] || null;
      const heldReason = `UNREAD_STATUS_FIELD:${unreadStatusFields.join(',')}`;
      if (heldMapping) await markMappingHeld(catalystApp, heldMapping.ROWID, heldReason);
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: heldMapping?.zoho_lead_id || null,
        external_lead_id: externalLeadId,
        status: 'FAILED',
        error_message: `UNREAD_STATUS_FIELD: ${unreadStatusFields.join(', ')}`,
        request_reference: requestReference,
      }, {
        scenarioCode: 'Unhappy 4',
        scenarioMessage: `Mapping failure — Fusion sent ${unreadStatusFields.join(', ')}, which is not read as the status`,
        reason: `Fusion webhook for ${externalLeadId} has a status field the middleware does not read (${unreadStatusFields.join(', ')}); nothing was applied to MG.`,
      });
      return { ok: true, skipped: true, held: true, reason: 'UNREAD_STATUS_FIELD', fields: unreadStatusFields };
    }
    // Fusion notes, activities and the like: nothing for MG to take, and
    // nothing to hold. Acknowledged so Fusion does not retry it.
    logger.info(
      'crmIntegrationService',
      `Fusion webhook for ${externalLeadId} (dealer ${integration.dealer_code}) has no status; nothing to apply to MG`
    );
    return { ok: true, skipped: true, reason: 'NO_STATUS_IN_WEBHOOK' };
  }
  if (!externalLeadId) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Webhook payload missing external lead id');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  return processResolvedInboundLead(
    catalystApp, integration, externalLeadId, externalRecord,
    [...fieldMappings, ...syntheticMappings], statusMappings, requestReference, zohoCrmService
  );
}

/**
 * Zoho-as-dealer-CRM path. A single Zoho notification can carry
 * multiple changed record ids (Zoho batches these), and — unlike a
 * generic REST webhook — carries no field values at all, only which
 * ids/fields changed. Each id must be fetched individually from the
 * dealer's Zoho org via getLead() before it can be mapped.
 *
 * Each id is processed independently: one id's failure (bad mapping,
 * transient Zoho error, etc.) must not prevent the others in the same
 * notification from syncing. Per-id outcomes are still written to
 * integration_logs exactly as before — this only changes how
 * externalLeadId/externalRecord get resolved, and how multiple ids in
 * one call are handled. The whole call is only reported as FAILED
 * (bubbled up to mark the webhook_events row) if every id in the batch
 * failed; markWebhookEventStatus/the HTTP response otherwise reflects
 * a pending result when failed IDs are durably retained; unretained
 * failures are surfaced so the sender can redeliver.
 */
async function processInboundWebhookForZohoCrm(catalystApp, integration, externalPayload, zohoCrmService) {
  const fieldMappings = await getFieldMappings(catalystApp, integration.ROWID);
  const statusMappings = await getStatusMappings(catalystApp, integration.ROWID);
  const adapter = crmAdapterFactory.getAdapter(integration.crm_type);

  const ids = Array.isArray(externalPayload.ids) ? externalPayload.ids : [];
  if (ids.length === 0) {
    const requestReference = crypto.randomUUID();
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Zoho notification payload missing ids');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  const results = [];
  let lastError = null;

  for (const externalLeadId of ids) {
    const requestReference = crypto.randomUUID();
    try {
      let zohoRecord;
      try {
        const fetched = await withCrmApiLimit(integration.crm_type,
          () => adapter.getLead(catalystApp, integration, externalLeadId), integration.ROWID);
        zohoRecord = fetched.raw?.data?.[0];
        if (!zohoRecord) throw Object.assign(new Error('Dealer returned no record'), { code: 'DEALER_RECORD_NOT_FOUND' });
      } catch (fetchError) {
        // Fetch failures happen before resolved-record processing creates a log.
        // Preserve the external ID durably before returning an acknowledged hold.
        await writeLog(catalystApp, {
          integration_id: integration.ROWID,
          dealer_code: integration.dealer_code,
          direction: 'EXTERNAL_CRM_TO_ZOHO', operation: 'UPDATE_LEAD',
          external_lead_id: externalLeadId, status: 'FAILED',
          error_message: `DEALER_FETCH_FAILED:${fetchError.code || fetchError.response?.status || 'UNAVAILABLE'}`.slice(0, 500),
          request_reference: requestReference,
        }, { scenarioCode: 'Unhappy 4', requirePersistence: true, notify: false });
        results.push({ externalLeadId, ok: false, held: true, error: 'DEALER_FETCH_FAILED' });
        continue;
      }

      const affectedFields = extractAffectedFieldNames(externalPayload, externalLeadId); 

      const result = await processResolvedInboundLead(
        catalystApp, integration, externalLeadId, zohoRecord,
        fieldMappings, statusMappings, requestReference, zohoCrmService,affectedFields 
      );
      results.push({ externalLeadId, ...result });
    } catch (err) {
      // A later durable mapping hold must not mask an earlier item whose
      // retry work could not be stored and turn the whole response into 202.
      if (!lastError || lastError.code === 'LEAD_MAPPING_NOT_FOUND'
        || err.code === 'INBOUND_WORK_NOT_PERSISTED') lastError = err;
      results.push({
        externalLeadId,
        ok: false,
        held: err.code === 'LEAD_MAPPING_NOT_FOUND',
        error: err.code || err.message,
      });
    }
  }

  // An exception outside the durable fetch hold is not acknowledged as
  // successful merely because another item worked. Redelivery remains safe
  // through the per-record state/echo checks.
  if (lastError) throw lastError;
  const held = results.some((r) => r.held && !r.terminal);
  return { ok: true, held, ...(held ? { reason: 'BATCH_ITEMS_PENDING' } : {}), results };
}

async function replayInboundLead(
  catalystApp, integration, externalLeadId, zohoCrmService = oemCrmService, { replay = false } = {}
) {
  const [fieldMappings, statusMappings] = await Promise.all([
    getFieldMappings(catalystApp, integration.ROWID),
    getStatusMappings(catalystApp, integration.ROWID),
  ]);
  const adapter = crmAdapterFactory.getAdapter(integration.crm_type);

  // A dealer record we hold a reference for but which the dealer CRM can no
  // longer produce is Unhappy 11 (partial transaction), NOT a mapping fault:
  // MG believes the lead was delivered and the dealer has nothing. The
  // register calls this the most damaging failure precisely because neither
  // side sees it, so it gets its own code rather than being folded into
  // FIELD_MAPPING_INVALID.
  let fetched;
  try {
    fetched = await withCrmApiLimit(integration.crm_type, () => adapter.getLead(catalystApp, integration, externalLeadId), integration.ROWID);
  } catch (err) {
    if (err.response?.status === 404 || err.response?.status === 204) {
      const missing = new Error(`Dealer record ${externalLeadId} no longer exists at the dealer CRM`);
      missing.code = 'DEALER_RECORD_NOT_FOUND';
      missing.externalLeadId = externalLeadId;
      throw missing;
    }
    throw err;
  }

  const raw = fetched.raw;
  const externalRecord = Array.isArray(raw?.data)
    ? raw.data[0]
    : (raw?.data && typeof raw.data === 'object' ? raw.data : raw);
  if (!externalRecord || typeof externalRecord !== 'object') {
    const err = new Error(`Dealer record ${externalLeadId} no longer exists at the dealer CRM`);
    err.code = 'DEALER_RECORD_NOT_FOUND';
    err.externalLeadId = externalLeadId;
    throw err;
  }
  return processResolvedInboundLead(
    catalystApp,
    integration,
    externalLeadId,
    externalRecord,
    fieldMappings,
    statusMappings,
    crypto.randomUUID(),
    zohoCrmService,
    null,
    { replay }
  );
}

/**
 * Whether held updates for this dealer are replayed from stored webhook
 * events: a CRM that cannot be read back (Fusion SD) with
 * INBOUND_EVENT_STORE on (Batch 6, audit M8), or Dealer Studio, whose held
 * updates are kept by dealerStudioHeldUpdates.js.
 */
function canReplayFromStoredEvents(integration) {
  return (usesInboundEventStore(integration) || dealerStudioHeldUpdates.storesHeldUpdates(integration)) && !crmAdapterFactory.supports(integration.crm_type, 'getLead');
}

// Stored events of one dealer lead read per replay (OEM review 4.3: was 10).
const STORED_EVENTS_TO_SCAN = 50;

// How long a Dealer Studio or Fusion SD webhook waits for the lead's lock before it
// is held (about 3.4 s in all, inside Dealer Studio's push timeout). A test may
// shorten it.
let DEALER_STUDIO_CLAIM_RETRY_DELAYS_MS = [700, 1200, 1500];
// Tests shorten the waits (crmIntegrationService._test.setDealerStudioClaimRetryDelays).
function setDealerStudioClaimRetryDelays(delays) {
  DEALER_STUDIO_CLAIM_RETRY_DELAYS_MS = delays;
}

const CLAIM_WAIT_CRM_TYPES = new Set(['DEALER_STUDIO', 'FUSION_SD']);

function storedEventTime(event, resolved) {
  return pathPolicy.parseTimestamp(resolved.record?.modified_at || resolved.record?.[FUSION_LOST_DETAIL]?.at)
    || parseProjectDateTime(event.CREATEDTIME)
    || null;
}

/**
 * Replays a held dealer update from the stored webhook events of that dealer
 * lead (OEM review 4.3). Events not yet done (anything but SUCCESS) that carry
 * a status or a permitted field edit are applied oldest first, by the dealer's
 * own event time, each marked SUCCESS once applied (the stale-event guard
 * quarantines one older than what the lead already holds). The first event
 * that is held again stops the run, keeping the order. With no unfinished
 * event left, the newest event carrying a status is applied, as before.
 * Returns a held result, writing nothing, when no usable event is stored.
 */
async function replayInboundLeadFromStoredEvent(
  catalystApp, integration, externalLeadId, zohoCrmService = oemCrmService, { replay = true } = {}
) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${WEBHOOK_EVENTS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_lead_id = '${safeQuoteForZcql(externalLeadId)}' ORDER BY CREATEDTIME DESC, ROWID DESC LIMIT ${STORED_EVENTS_TO_SCAN}`
  );
  const [fieldMappings, statusMappings] = await Promise.all([
    getFieldMappings(catalystApp, integration.ROWID),
    getStatusMappings(catalystApp, integration.ROWID),
  ]);

  const dealerStudio = integration.crm_type === 'DEALER_STUDIO';
  // Newest first, as read.
  const candidates = [];
  for (const wrapped of rows) {
    const event = wrapped[WEBHOOK_EVENTS_TABLE];
    if (!event.payload_encrypted) continue;
    if (dealerStudio) {
      const held = dealerStudioHeldUpdates.resolveHeldUpdate(event);
      if (held) candidates.push({ event, resolved: held, at: pathPolicy.parseTimestamp(held.at) || storedEventTime(event, held) });
      continue;
    }
    let payload;
    try {
      payload = JSON.parse(integrationAuthService.decrypt(event.payload_encrypted));
    } catch (err) {
      logger.error('crmIntegrationService', `Stored webhook event ${event.ROWID} could not be read; skipped`, err);
      continue;
    }
    if (!payload || typeof payload !== 'object') continue;
    const resolved = resolveInboundRecord(integration, payload, fieldMappings);
    if (String(resolved.externalLeadId || '') !== String(externalLeadId)) continue;
    if (!resolved.hasStatus && !resolved.hasFieldEdits) continue;
    candidates.push({ event, resolved, at: storedEventTime(event, resolved) });
  }

  const apply = async ({ event, resolved }) => {
    let result = await processResolvedInboundLead(
      catalystApp, integration, externalLeadId, resolved.record,
      [...fieldMappings, ...(resolved.syntheticMappings || [])], statusMappings,
      crypto.randomUUID(), zohoCrmService, null, { replay }
    );
    // A stored Dealer Studio update whose only difference is a protected field stays
    // refused however often it is replayed: it is finished, and its Unhappy 6 stands.
    if (dealerStudio && result?.held && result.reason === 'OWNERSHIP_CONFLICT') result = { ...result, held: false };
    if (!result?.held || result?.terminal) {
      try {
        await markWebhookEventStatus(catalystApp, event.ROWID, 'SUCCESS',
          result?.terminal ? `TERMINAL:${result.reason}` : undefined);
      } catch (err) {
        logger.error('crmIntegrationService', `Could not mark stored webhook event ${event.ROWID} SUCCESS`, err);
      }
    }
    return result;
  };

  const unfinished = candidates
    .filter(({ event }) => event.processing_status !== 'SUCCESS')
    .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  if (unfinished.length > 0) {
    // The net change, not every step: a status-only event that a newer
    // unfinished status supersedes is closed without being applied, so an
    // intermediate status is never written to MG on the way.
    const newestStatusAt = Math.max(...unfinished
      .filter(({ resolved }) => resolved.hasStatus)
      .map(({ at }) => at?.getTime() ?? 0));
    let result;
    for (const candidate of unfinished) {
      const superseded = candidate.resolved.hasStatus && !candidate.resolved.hasFieldEdits
        && (candidate.at?.getTime() ?? 0) < newestStatusAt;
      if (superseded) {
        try {
          await markWebhookEventStatus(catalystApp, candidate.event.ROWID, 'SUCCESS', 'TERMINAL:SUPERSEDED');
        } catch (err) {
          logger.error('crmIntegrationService', `Could not close superseded stored webhook event ${candidate.event.ROWID}`, err);
        }
        continue;
      }
      result = await apply(candidate);
      if (result?.held && !result?.terminal) return result;
    }
    return result;
  }

  if (dealerStudio) {
    // Every stored copy is already applied or superseded: never apply one again.
    if (candidates.length > 0 || await dealerStudioHeldUpdates.heldUpdatesOvertaken(catalystApp, integration, externalLeadId)) {
      return { skipped: true, reason: 'SUPERSEDED_BY_LATER_UPDATE' };
    }
    return { skipped: true, held: true, reason: 'NO_STORED_EVENT' };
  }

  const newestWithStatus = candidates.find(({ resolved }) => resolved.hasStatus);
  if (newestWithStatus) return apply(newestWithStatus);
  return { skipped: true, held: true, reason: 'NO_STORED_EVENT' };
}

/** A waiting Dealer Studio update that a newer applied post has replaced: nothing to do, nothing to report. */
function supersededResult(integration, mapping) {
  logger.info(
    'crmIntegrationService',
    `Dealer Studio update for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}) was replaced by a newer one while it waited; not applied`
  );
  return { skipped: true, terminal: true, reason: 'SUPERSEDED_BY_LATER_UPDATE' };
}

/**
 * Shared tail end of the inbound flow, once a single external lead id
 * and its flat field-value record are in hand — identical for a
 * generic REST dealer CRM (externalRecord = the raw webhook payload)
 * and a Zoho-dealer-CRM lead (externalRecord = the record fetched via
 * getLead()). This is the unchanged body that used to live directly
 * inside processInboundWebhook, from the lead-mapping lookup onward.
 */
async function processResolvedInboundLead(
  catalystApp, integration, externalLeadId, externalRecord,
  fieldMappings, statusMappings, requestReference, zohoCrmService,
  affectedFields = null,
  { replay = false, heldUpdate = null } = {}
) {
  // replay: this is the Unhappy 4 replay sweep re-checking an update that
  // is already held with an open FAILED log. A still-failing replay must
  // not add a second timeline entry or a second alert — the original
  // Unhappy 4 stays the single open record until it is resolved.
  const mappingRows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE integration_id = ${integration.ROWID} AND dealer_code = '${safeQuoteForZcql(integration.dealer_code)}' AND external_crm_lead_id = '${safeQuoteForZcql(externalLeadId)}' LIMIT 1`
  );

  if (mappingRows.length === 0) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'LEAD_MAPPING_NOT_FOUND',
      request_reference: requestReference,
    }, {
      scenarioCode: 'Unhappy 7',
      notify: true,
      reason: `Dealer update ${externalLeadId} arrived before its lead mapping existed; queued for replay.`,
    });
    const err = new Error(`No lead mapping found for external lead ${externalLeadId}`);
    err.code = 'LEAD_MAPPING_NOT_FOUND';
    throw err;
  }

  const mapping = mappingRows[0][LEAD_INTEGRATIONS_TABLE];

  // Claimed for the duration of this whole attempt — every write this
  // function can make (the Unhappy 7/6/4 holds below, and the actual MG
  // write + its two local bookkeeping writes) sits inside this closure.
  // Reuses the EXACT SAME claim mechanism/table/key format
  // syncLeadToExternalCrm already uses for outbound sync, keyed
  // identically (`lead:${mapping.zoho_lead_id}`), so an
  // inbound webhook for this lead and an outbound MG->dealer sync for
  // the SAME lead, including a new dealer after reassignment, coordinate on one lock — not two separate
  // locks that could still race each other. See outboundSyncClaimService.js;
  // nothing about that file changes for this.
  const runClaimed = () => outboundSyncClaimService.withOutboundSyncClaim(
    catalystApp,
    integration.ROWID,
    mapping.zoho_lead_id,
    requestReference,
    () => attemptInboundLeadUpdate(
      catalystApp, integration, externalLeadId, externalRecord,
      fieldMappings, statusMappings, requestReference, zohoCrmService,
      affectedFields, replay, mapping
    )
  );
  let claimResult = await runClaimed();
  // Dealer Studio posts the cluster the moment MG creates or updates a lead, while
  // that push still holds the lead's lock, and it never sends a post again. So wait out a busy lock for a few seconds
  // instead of holding the post, or a status change in that window is lost.
  // Fusion SD gets the same wait (17 Nov 2026): one save in Fusion can post two
  // webhooks in the same second, and the second lost the lock, so its status
  // change was held and, without INBOUND_EVENT_STORE, never applied.
  if (CLAIM_WAIT_CRM_TYPES.has(integration.crm_type) && !replay) {
    for (const waitMs of DEALER_STUDIO_CLAIM_RETRY_DELAYS_MS) {
      if (!(claimResult?.skipped && claimResult.reason === 'CONCURRENT_SYNC_IN_PROGRESS')) break;
      // Stored before the wait, so a newer post that gets the lock first can mark
      // this one as replaced (dealerStudioHeldUpdates.js).
      if (heldUpdate) await heldUpdate.save();
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (heldUpdate && await heldUpdate.isSuperseded()) return supersededResult(integration, mapping);
      claimResult = await runClaimed();
    }
  }

  if (claimResult?.skipped && ['CONCURRENT_SYNC_IN_PROGRESS', 'CLAIM_UNAVAILABLE'].includes(claimResult.reason)) {
    // CLAIM_UNAVAILABLE: the claim could not be stored (SYNC_CLAIM_FAIL_CLOSED,
    // Batch 8); held for the replay sweep the same way.
    const holdCode = claimResult.reason === 'CLAIM_UNAVAILABLE' ? 'CLAIM_UNAVAILABLE' : 'CONCURRENT_UPDATE_IN_PROGRESS';
    // A fresh (non-replay) delivery that loses the claim race must not be
    // silently dropped — nothing would ever pick it up again. Hold it the
    // same way every other "can't apply this right now" case in this
    // function already does, so inboundReplayScheduler.js's existing
    // sweep finds and retries it. A replay call that loses the race is
    // already a held/FAILED row from a prior attempt — inboundReplayScheduler.js's
    // own `replay?.held` check (which this result's `held: true` below
    // satisfies) already re-marks it attempted without a second log entry.
    if (!replay) {
      const stored = heldUpdate ? await heldUpdate.save() : false;
      if (heldUpdate && await heldUpdate.isSuperseded()) return supersededResult(integration, mapping);
      // Only promise a retry that can happen: from the dealer's record, or a stored copy.
      const retried = heldUpdate ? stored
        : crmAdapterFactory.supports(integration.crm_type, 'getLead') || usesInboundEventStore(integration);
      const next = retried ? 'queued for automatic retry.' : "not retried automatically; the dealer's next update will carry it.";
      const nextReason = retried ? 'it will be retried automatically.' : "it is not retried automatically, so check the lead if the dealer sends no further update.";
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'FAILED',
        error_message: holdCode,
        request_reference: requestReference,
      }, {
        scenarioCode: 'Unhappy 4',
        scenarioMessage: holdCode === 'CLAIM_UNAVAILABLE'
          ? `The update could not be locked against concurrent changes; ${next}`
          : `Another update for this lead was already in progress; ${next}`,
        notify: mapping.last_error !== holdCode,
        reason: holdCode === 'CLAIM_UNAVAILABLE'
          ? `The sync claim for this lead could not be stored, so the update was not applied without duplicate protection; ${nextReason}`
          : `A concurrent inbound or outbound operation for this lead was already in progress when this update arrived; ${nextReason}`,
      });
      await markMappingHeld(catalystApp, mapping.ROWID, holdCode);
    }
    return { ...claimResult, held: true };
  }

  return claimResult;
}

/**
 * After a dealer change is applied to MG: sets, in the snapshot of what was
 * last sent to the dealer, the fields that change touched to what MG would
 * now send for them. Without a snapshot (a lead delivered before the switch)
 * only those fields are recorded, so the next update still sends every other
 * field, including an MG edit that has not reached the dealer yet. Never
 * fails the update.
 */
async function recordDealerChangeAsSent(catalystApp, integration, mapping, leadAfter, dealerChange, fieldMappings, statusMappings) {
  let current;
  try {
    current = buildOutboundPayload(leadAfter, fieldMappings, statusMappings, {
      crmType: integration.crm_type,
      operation: 'UPDATE_LEAD',
    });
  } catch (err) {
    logger.error('crmIntegrationService', `Could not record dealer change as sent for lead ${mapping.zoho_lead_id}`, err);
    return;
  }
  const next = { ...(sentPayloadSnapshot.read(mapping) || {}) };
  fieldMappings
    .filter((row) => Object.prototype.hasOwnProperty.call(dealerChange, row.source_field) && row.target_field)
    .forEach(({ target_field: target }) => {
      if (current[target] === undefined) delete next[target];
      else next[target] = current[target];
    });
  await sentPayloadSnapshot.store(catalystApp, mapping.ROWID, next);
}

// What a Fusion dealer reported as Won or Delivered. These have no MG status, so the first one
// only sets the outcome (and is logged with the dealer's word); a later one (Won, then Delivered)
// changes nothing in MG and used to leave no trace. It is now recorded once per change of word, so
// the lead page can show Fusion's current status. Never fails the webhook.
async function recordFusionDealerStatus(catalystApp, { integration, mapping, externalLeadId, existingLeadRow, status, requestReference }) {
  try {
    const latest = await dealerStatusService.readLatestDealerStatus(catalystApp, mapping.zoho_lead_id);
    if (latest && dealerStatusService.same(latest.status, status)) return false;
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'SUCCESS',
      request_reference: requestReference,
      field_changes: JSON.stringify([{
        field: 'dealer_status', from: latest?.status || '', to: status,
        raw_dealer_value: status, received_at: new Date().toISOString(),
      }]),
    }, { scenarioCode: 'Happy 5', leadRow: existingLeadRow });
    return true;
  } catch (err) {
    logger.error('crmIntegrationService', `Could not record Fusion status "${status}" for lead ${mapping?.zoho_lead_id}`, err);
    return false;
  }
}

// An order outcome goes to Fusion as Won. A dealer that has since marked the lead Delivered must not
// be sent Won over it: the status goes out as Delivered (the dealer's own word) instead.
async function keepFusionStatusAhead(catalystApp, payload, fieldMappings, zohoLeadId) {
  try {
    const statusMapping = fieldMappings.find((m) => m.source_field === 'lead_status' && m.target_field);
    const target = statusMapping?.target_field;
    if (!target || !dealerStatusService.same(payload[target], 'Won')) return;
    const latest = await dealerStatusService.readLatestDealerStatus(catalystApp, zohoLeadId);
    if (latest && dealerStatusService.same(latest.status, 'Delivered')) payload[target] = 'Delivered';
  } catch (err) {
    logger.error('crmIntegrationService', `Could not check the dealer's status for lead ${zohoLeadId}`, err);
  }
}

// Mapping states in which an MG change has not reached the dealer yet and a
// retry (or, once stopped, an admin replay) will send it. Only outbound
// failures set them.
const OUTBOUND_PENDING_STATES = new Set(['FAILED', 'FAILED_CRITICAL', 'RETRY_EXHAUSTED']);

function keepsPendingOutboundRetry(mapping) {
  return isKeepOutboundRetryOnInboundEnabled() && OUTBOUND_PENDING_STATES.has(mapping?.sync_status);
}

// Fusion enquiryStatus values with no MG meaning (Q1, 13 Oct 2026).
const FUSION_UNAPPLIED_STATUSES = new Set(['won', 'delivered']);

// MG's stored value for the Retail Order outcome (Enquiry_Outcome picklist).
const FUSION_WON_OUTCOME = 'Purchase';

// MG's status for a lead the dealer has marked Won (only for a lead MG still has waiting).
const FUSION_WON_STATUS = 'Contacted';

// MG's status for a lead with a completed test drive (only for a lead MG still has waiting).
const TEST_DRIVE_STATUS = 'Contacted';

// The outcome when a dealer closes an enquiry (Dealer Studio converted / delivered,
// Fusion Won / Delivered) depends on the Lead Department (MG weekly meeting and
// minutes, 24 Nov 2026): a Service or Customer Care enquiry (e.g. a Service Booking)
// is never a Retail Order, it is "Actioned" (MG relabelled the Enquiry_Outcome value
// "Outcome Not Required"). Sales, and for now every other department (General, Parts:
// awaiting MG's answer), keep Retail Order.
const ACTIONED_OUTCOME = 'Outcome Not Required';

const ACTIONED_DEPARTMENTS = new Set(['service', 'customer care']);

// MG's labels and stored values for the same outcome, for comparing with MG's record.
const OUTCOME_ALIASES = Object.freeze({ 'retail order': 'purchase', actioned: 'outcome not required' });

function closedEnquiryOutcome(leadRow) {
  const department = String(leadRow?.lead_department ?? '').trim().toLowerCase();
  return ACTIONED_DEPARTMENTS.has(department) ? ACTIONED_OUTCOME : FUSION_WON_OUTCOME;
}

function sameOutcome(a, b) {
  const norm = (value) => {
    const key = String(value ?? '').trim().toLowerCase();
    return OUTCOME_ALIASES[key] || key;
  };
  return norm(a) === norm(b);
}

// Fusion "Lost" sets MG's status to Lost Lead and its Enquiry Outcome to Lost, unless
// the lead already has an order outcome (those are final and are never replaced).
const FUSION_LOST_STATUS = 'Lost Lead';

const FUSION_LOST_OUTCOME = 'Lost';

// MG's Enquiry Status for a lead the dealer has disqualified (closes it as Lost).
const NOT_QUALIFIED_STATUS = 'Not Qualified';

const FUSION_FINAL_OUTCOMES = new Set(['purchase', 'retail order', 'on-sold', 'on-sold demo', 'fleet order', 'lost']);

function hasProgressedBeyondWaiting(mgStatus) {
  const status = String(mgStatus ?? '').trim();
  return status !== '' && status !== '-None-' && !pathPolicy.isWaitingForDealerActionStatus(status);
}

// Whether the dealer status is exactly what MG's current status is sent out as.
function isCurrentOutboundStatus(mgStatus, dealerStatus, statusMappings) {
  try {
    const sent = leadMappingService.mapStatus(mgStatus, statusMappings, 'ZOHO_TO_EXTERNAL');
    return pathPolicy.normalizeStatus(sent) === pathPolicy.normalizeStatus(dealerStatus);
  } catch {
    return false; // MG-only or unmapped status: nothing of it was sent
  }
}

// How far ahead of this server's clock a dealer's event time may be and still
// be trusted as an ordering key and a business date.
const EVENT_TIME_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * When the dealer's change happened, as the event states it: Zoho's
 * Modified_Time, Fusion's pushed_at (kept as modified_at, or on the Lost detail)
 * or Dealer Studio's updated_at (modified_at). Null when absent, unreadable or
 * implausibly in the future.
 */
function inboundEventTime(externalRecord) {
  const raw = externalRecord?.Modified_Time || externalRecord?.modified_at || externalRecord?.[FUSION_LOST_DETAIL]?.at;
  const at = pathPolicy.parseTimestamp(raw);
  if (!at || at.getTime() > Date.now() + EVENT_TIME_FUTURE_TOLERANCE_MS) return null;
  return at;
}

/** The mapping's last applied inbound event time, read inside the lead lock; null when none or no column. */
async function lastAppliedInboundEventTime(catalystApp, mappingRowId) {
  try {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${LEAD_INTEGRATIONS_TABLE} WHERE ROWID = ${Number(mappingRowId)} LIMIT 1`
    );
    return pathPolicy.parseTimestamp(rows[0]?.[LEAD_INTEGRATIONS_TABLE]?.last_inbound_event_at);
  } catch (err) {
    logger.error('crmIntegrationService', `Could not read the last applied event time of mapping ${mappingRowId}; ordering not checked`, err);
    return null;
  }
}

/** Moves the marker forward only. Best effort: a missing column is logged once per call, never fatal. */
async function recordAppliedInboundEventTime(catalystApp, mappingRowId, eventAt, previous) {
  if (!eventAt || (previous && previous >= eventAt)) return;
  try {
    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mappingRowId,
      last_inbound_event_at: toCatalystDateTime(eventAt),
    });
  } catch (err) {
    logger.error(
      'crmIntegrationService',
      `Could not record the applied event time on mapping ${mappingRowId} (does lead_integrations.last_inbound_event_at exist?)`,
      err
    );
  }
}

/**
 * Runs inside the lead's mutation lock (OEM review 4.2). An event older than
 * the last one applied to this lead is quarantined, not applied: a late or
 * replayed "Lost" must not overwrite a newer "Prospect Lost". An event with no
 * readable time is applied as before but never moves the marker. Every event
 * that is evaluated without being held moves the marker forward.
 */
async function attemptInboundLeadUpdate(
  catalystApp, integration, externalLeadId, externalRecord,
  fieldMappings, statusMappings, requestReference, zohoCrmService,
  affectedFields, replay, mapping
) {
  const guard = isInboundStaleEventGuardEnabled() && mapping?.ROWID;
  const eventAt = guard ? inboundEventTime(externalRecord) : null;
  const lastApplied = eventAt ? await lastAppliedInboundEventTime(catalystApp, mapping.ROWID) : null;
  if (eventAt && lastApplied && eventAt < lastApplied) {
    logger.info(
      'crmIntegrationService',
      `Stale event for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}): event ${eventAt.toISOString()} is older than the last applied ${lastApplied.toISOString()}; not applied`
    );
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'SKIPPED',
      error_message: 'STALE_EVENT',
      request_reference: requestReference,
      field_changes: JSON.stringify([{ field: 'event_time', event_at: eventAt.toISOString(), last_applied_at: lastApplied.toISOString() }]),
    }, { scenarioMessage: 'Older dealer event not applied over a newer one' });
    return { skipped: true, terminal: true, reason: 'STALE_EVENT' };
  }

  const result = await attemptInboundLeadUpdateCore(
    catalystApp, integration, externalLeadId, externalRecord,
    fieldMappings, statusMappings, requestReference, zohoCrmService,
    affectedFields, replay, mapping
  );
  if (eventAt && !result?.held) {
    await recordAppliedInboundEventTime(catalystApp, mapping.ROWID, eventAt, lastApplied);
  }
  return result;
}

/** Whether this exact ownership conflict (Unhappy 6) is already on the lead's timeline. A failed read says no. */
async function hasOwnershipConflictLog(catalystApp, integration, externalLeadId, fieldChanges) {
  try {
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM ${INTEGRATION_LOGS_TABLE} WHERE integration_id = ${integration.ROWID} AND external_lead_id = '${safeQuoteForZcql(externalLeadId)}' AND error_message = 'OWNERSHIP_CONFLICT' ORDER BY CREATEDTIME DESC LIMIT 50`
    );
    return rows.some((row) => row[INTEGRATION_LOGS_TABLE].field_changes === fieldChanges);
  } catch (err) {
    logger.error('crmIntegrationService', `Could not read earlier ownership conflicts of dealer lead ${externalLeadId}`, err);
    return false;
  }
}

async function attemptInboundLeadUpdateCore(
  catalystApp, integration, externalLeadId, externalRecord,
  fieldMappings, statusMappings, requestReference, zohoCrmService,
  affectedFields, replay, mapping
) {
  // NOTE: the echo check that used to sit here hashed `externalRecord`
  // (the dealer CRM's whole record) and compared it against a hash of
  // our mapped OUTBOUND payload. Those two objects never match, so it
  // never fired. It now happens after mapping, against a canonical
  // internal-state fingerprint — see the ECHO GUARD below.

  // Snapshot BEFORE update — the only chance to capture "from" values.
  const existingLeadRowsBefore = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(mapping.zoho_lead_id)}' LIMIT 1`
  );
  const existingLeadRow = existingLeadRowsBefore.length > 0 ? existingLeadRowsBefore[0][LEADS_TABLE] : null;

  if (!existingLeadRow) {
    if (!replay) await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'LEAD_MAPPING_NOT_FOUND',
      request_reference: requestReference,
    }, {
      scenarioCode: 'Unhappy 7',
      notify: mapping.last_error !== 'LEAD_MAPPING_NOT_FOUND',
      reason: 'Dealer update arrived before the corresponding MG lead mirror was available.',
    });
    await markMappingHeld(catalystApp, mapping.ROWID, 'LEAD_MAPPING_NOT_FOUND');
    const err = new Error(`MG lead ${mapping.zoho_lead_id} is not available yet; update held for replay`);
    err.code = 'LEAD_MAPPING_NOT_FOUND';
    throw err;
  }

  const currentIntegration = await readCurrentIntegration(catalystApp, integration);
  const currentDealer = await findDealerByCode(catalystApp, integration.dealer_code);
  let lifecycleReason = null;
  if (existingLeadRow.sync_status === 'Removed') lifecycleReason = 'LEAD_REMOVED';
  else if (existingLeadRow.dealer_code !== integration.dealer_code
    || currentIntegration?.dealer_code !== existingLeadRow.dealer_code) lifecycleReason = 'DEALER_ROUTING_INVALID';
  else if (integrationUnavailable(currentIntegration, 'inbound') || !currentDealer || currentDealer.sync_status === 'Removed') {
    lifecycleReason = 'DEALER_CONFIGURATION_INVALID';
  }
  if (lifecycleReason) return retireObsoleteMapping(catalystApp, integration, mapping.zoho_lead_id, lifecycleReason);
  // The event was authenticated/resolved against this configuration. Do not
  // apply its record using a different CRM configuration saved in the meantime.
  if (currentIntegration.crm_type !== integration.crm_type || currentIntegration.base_url !== integration.base_url) {
    throw Object.assign(new Error('Integration configuration changed during inbound processing'), { code: 'INTEGRATION_CONFIGURATION_CHANGED' });
  }
  if (resolveConsentValue(existingLeadRow.accept_privacy_policy) !== true) {
    return handleConsentMismatch(catalystApp, currentIntegration, existingLeadRow, mapping.zoho_lead_id,
      requestReference, 'INBOUND', resolveConsentValue(existingLeadRow.accept_privacy_policy));
  }
  integration = currentIntegration;

  const consentFieldMapping = fieldMappings.find((m) => m.source_field === 'accept_privacy_policy');
  if (consentFieldMapping) {
    const consentWasSent = Object.prototype.hasOwnProperty.call(
      externalRecord,
      consentFieldMapping.target_field
    );
    const rawIncomingConsent = consentWasSent
      ? externalRecord[consentFieldMapping.target_field]
      : existingLeadRow.accept_privacy_policy;
    const incomingConsentValue = resolveConsentValue(rawIncomingConsent);
    if (consentWasSent && incomingConsentValue !== true) {
      return handleConsentMismatch(
        catalystApp, integration, existingLeadRow, mapping.zoho_lead_id,
        requestReference, 'INBOUND', incomingConsentValue
      );
    }
  }

  // Status and privacy are governed separately: status must pass through
  // the approved status map, and MG is authoritative for privacy consent.
  // Copying either raw value through the generic mapper is what previously
  // allowed an unmapped dealer status or privacy edit to leak into MG.
  const effectiveFieldMappings = affectedFields
    ? fieldMappings.filter((mappingRow) => affectedFields.includes(mappingRow.target_field))
    : fieldMappings;
  const mappedUpdate = leadMappingService.mapExternalLeadToZoho(
    externalRecord,
    effectiveFieldMappings,
    { excludeSourceFields: ['lead_status', 'accept_privacy_policy'] }
  );

  // Whether this post itself carries a completed test drive, before an unchanged or
  // backwards outcome is dropped below (read for the Test Drive -> Contacted rule).
  const testDriveInPost = String(mappedUpdate.enquiry_outcome ?? '').trim().toLowerCase() === 'test drive';

  // Dealer Studio re-posts the cluster on every change, and Fusion re-sends the
  // newest test drive, so a completed test drive reappears after the lead has
  // become an order: it must not move the outcome backwards.
  if (
    ['DEALER_STUDIO', 'FUSION_SD'].includes(integration.crm_type) &&
    mappedUpdate.enquiry_outcome === 'Test Drive' &&
    !mayApplyTestDriveOutcome(existingLeadRow.enquiry_outcome)
  ) {
    delete mappedUpdate.enquiry_outcome;
  }

  // Dealer Studio re-posts every field on every change, in its own formatting: only a real
  // difference from MG's value is an edit (see dropFormattingOnlyChanges).
  let formattingOnlyDropped = integration.crm_type === 'DEALER_STUDIO'
    ? dropFormattingOnlyChanges(mappedUpdate, existingLeadRow) : 0;

  // Every dealer CRM: a name that is MG's name with its own words added again
  // ("Lyall Stevens STEVENS") is the dealer's last name echoed on top of the full
  // name, not an edit; taking it grew the name on every round trip (MG weekly
  // meeting, 15 Dec 2026). A real name change still applies.
  if (
    mappedUpdate.customer_name !== undefined &&
    isRepeatedNameEcho(mappedUpdate.customer_name, existingLeadRow.customer_name)
  ) {
    delete mappedUpdate.customer_name;
    formattingOnlyDropped += 1;
  }

  const statusFieldMapping = fieldMappings.find((m) => m.source_field === 'lead_status');
  const statusTargetField = statusFieldMapping ? statusFieldMapping.target_field : 'status';
  const incomingStatusValue = externalRecord[statusTargetField];

  let isStatusSync = affectedFields
    ? affectedFields.includes(statusTargetField)
    : Object.prototype.hasOwnProperty.call(externalRecord, statusTargetField);
  const fusionV2 = integration.crm_type === 'FUSION_SD' && isFusionInboundV2Enabled();

  // Unhappy 9 is decided on the dealer's RAW value, before the status
  // map can erase the distinction. Captured here so it survives into
  // the log classification below.
  const rawDealerStatus = incomingStatusValue;
  let fusionDealerStatus = null; // Fusion Won or Delivered that set the outcome on this event

  if (isStatusSync) {
    try {
      mappedUpdate.lead_status = leadMappingService.mapStatus(
        incomingStatusValue,
        statusMappings,
        'EXTERNAL_TO_ZOHO',
        { validDestinationValues: pathPolicy.getMgLeadStatusSet() }
      );
    } catch (err) {
      // Fusion Won / Delivered have no MG status. Like Dealer Studio's converted /
      // delivered, they set MG's Enquiry Outcome to Retail Order (stored as
      // "Purchase") and leave the Enquiry Status alone. An outcome the lead has
      // already moved to (Retail, Fleet, On-Sold, Lost) is never replaced. Not
      // held: a Fusion lead cannot be read back or replayed (no getLead), so a
      // hold would never clear. An admin inbound row for them still takes
      // precedence (it never reaches this catch).
      if (fusionV2 && FUSION_UNAPPLIED_STATUSES.has(pathPolicy.normalizeStatus(incomingStatusValue))) {
        if (!mayApplyTestDriveOutcome(existingLeadRow.enquiry_outcome)) {
          logger.info(
            'crmIntegrationService',
            `Fusion status "${incomingStatusValue}" for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}) leaves MG unchanged: the outcome is already "${existingLeadRow.enquiry_outcome}"`
          );
          await recordFusionDealerStatus(catalystApp, {
            integration, mapping, externalLeadId, existingLeadRow,
            status: String(incomingStatusValue).trim(), requestReference,
          });
          return { skipped: true, reason: 'FUSION_STATUS_NOT_APPLIED' };
        }
        // Retail Order, or Actioned for a Service / Customer Care enquiry (24 Nov 2026).
        mappedUpdate.enquiry_outcome = closedEnquiryOutcome(existingLeadRow);
        fusionDealerStatus = String(incomingStatusValue).trim();
        // A dealer that marks the lead Won has worked it, so a lead MG still has waiting
        // for the dealer (Not Contacted / Update Pending) also becomes Contacted
        // (MG, 17 Nov 2026). A lead MG has already progressed keeps its own status.
        if (!hasProgressedBeyondWaiting(existingLeadRow.lead_status)) {
          mappedUpdate.lead_status = FUSION_WON_STATUS;
          isStatusSync = true;
        } else {
          isStatusSync = false;
        }
      } else {
      const rawStatusScenario = pathPolicy.classifyDealerStatus(incomingStatusValue);
      const heldScenarioCode = rawStatusScenario?.code === 'Unhappy 9'
        ? 'Unhappy 9'
        : 'Unhappy 4';
      // Hold the raw value for review. Never write a blank or unapproved
      // status and never continue with a misleading success log. Spam/junk
      // remains Unhappy 9 while a missing or invalid map is corrected.
      logger.error(
        'crmIntegrationService',
        `Unmapped dealer status "${incomingStatusValue}" for dealer ${integration.dealer_code} — held pending an MG mapping decision`,
        err
      );
      if (!replay) {
        await writeLog(catalystApp, {
          integration_id: integration.ROWID,
          dealer_code: integration.dealer_code,
          direction: 'EXTERNAL_CRM_TO_ZOHO',
          operation: 'UPDATE_LEAD',
          zoho_lead_id: mapping.zoho_lead_id,
          external_lead_id: externalLeadId,
          status: 'FAILED',
          error_message: `STATUS_MAPPING_NOT_FOUND: dealer sent "${incomingStatusValue}"`,
          request_reference: requestReference,
        }, {
          scenarioCode: heldScenarioCode,
          unmappedStatusValue: incomingStatusValue,
          ...(heldScenarioCode === 'Unhappy 4' ? {
            scenarioMessage: `Mapping failure — dealer status "${incomingStatusValue}" is not in the approved map; held for an MG mapping decision`,
          } : {}),
          notify: mapping.last_error !== `UNMAPPED_STATUS:${incomingStatusValue}`,
          leadRow: existingLeadRow,
          reason: `Mapping failure: unmapped dealer status "${incomingStatusValue}" was held and not written to MG.`,
        });
      }

      await markMappingHeld(catalystApp, mapping.ROWID, `UNMAPPED_STATUS:${incomingStatusValue}`);
      return {
        skipped: true,
        held: true,
        reason: 'STATUS_MAPPING_NOT_FOUND',
        heldValue: incomingStatusValue,
        scenarioCode: heldScenarioCode,
      };
      }
    }
  }

  // Unhappy 9: whatever the dealer's own status map produces for a
  // spam/junk rejection (AU008's verified pair is "Junk Lead" -> "Junk
  // Lead"), MG's Lead_Status is normalized to "Not Qualified" so MG's
  // picklist consistently reflects a dealer rejection. This only overrides
  // the value about to be written for THIS field on THIS event — it does
  // not touch integration_status_mappings, so every other status
  // translation (Happy 2/5, Unhappy 4, etc.) is unaffected. The dealer's
  // own wording is kept as rawDealerStatus and carried into this event's
  // field_changes (raw_dealer_value below) and alert reason as the
  // rejection reason, so it is never lost.
  if (isStatusSync && pathPolicy.classifyDealerStatus(rawDealerStatus)?.code === 'Unhappy 9') {
    mappedUpdate.lead_status = 'Not Qualified';
  }

  // Many MG statuses go to Fusion as one Fusion status (Q1): every worked
  // status as "Open", every lost one as "Prospect Lost". So a Fusion status
  // that is what MG's current status is already sent as is no news (Fusion
  // may echo our own PATCH), and Fusion "Open" never moves a lead MG has
  // progressed back to Not Contacted; it only moves one still waiting for
  // the dealer (Update Pending). MG keeps its status; nothing is held or
  // alerted, because nothing is wrong.
  if (
    fusionV2 &&
    isStatusSync &&
    mappedUpdate.lead_status !== undefined &&
    (
      isCurrentOutboundStatus(existingLeadRow.lead_status, rawDealerStatus, statusMappings) ||
      (
        pathPolicy.isWaitingForDealerActionStatus(mappedUpdate.lead_status) &&
        hasProgressedBeyondWaiting(existingLeadRow.lead_status)
      )
    )
  ) {
    delete mappedUpdate.lead_status;
    isStatusSync = false;
    if (Object.keys(mappedUpdate).length === 0) {
      return { skipped: true, reason: 'FUSION_STATUS_KEPT_MG_STATUS' };
    }
  }

  // A Fusion or Dealer Studio "Lost" that really moves the lead to Lost Lead closes
  // it, so MG's Enquiry Outcome becomes "Lost" too (Q29: Lost -> Lost; MG, 17 Nov
  // 2026; Dealer Studio the same, 20 Nov 2026). An outcome the lead already holds as
  // an order (Purchase, Fleet, On-Sold) is never replaced. Only when MG's lead is not
  // already Lost, so an echo or a repeat of a Lost MG already holds stays a no-change
  // (or a reason-only update). A completed test drive in the same post (Dealer
  // Studio re-posts the whole cluster; Fusion re-sends its newest test drive)
  // gives way to Lost.
  const dealerStudio = integration.crm_type === 'DEALER_STUDIO';
  if (
    (fusionV2 || dealerStudio) &&
    isStatusSync &&
    mappedUpdate.lead_status === FUSION_LOST_STATUS &&
    (mappedUpdate.enquiry_outcome === undefined ||
      mappedUpdate.enquiry_outcome === 'Test Drive') &&
    !['lost lead', 'lost'].includes(String(existingLeadRow.lead_status ?? '').trim().toLowerCase()) &&
    !FUSION_FINAL_OUTCOMES.has(String(existingLeadRow.enquiry_outcome ?? '').trim().toLowerCase())
  ) {
    mappedUpdate.enquiry_outcome = FUSION_LOST_OUTCOME;
  }

  // A dealer that moves the lead to Not Qualified (from any CRM) has closed it, so
  // MG's Enquiry Outcome becomes "Lost" too, not Outcome Pending (MG weekly meeting,
  // 15 Dec 2026). The Closed Date (Sold_Date) is then stamped with the day the status
  // changed (leadActivityDateFields). Same guards as Lost above: only when the lead is
  // not already Not Qualified in MG, and an order outcome is never replaced.
  if (
    isStatusSync &&
    mappedUpdate.lead_status === NOT_QUALIFIED_STATUS &&
    (mappedUpdate.enquiry_outcome === undefined ||
      mappedUpdate.enquiry_outcome === 'Test Drive') &&
    String(existingLeadRow.lead_status ?? '').trim().toLowerCase() !== 'not qualified' &&
    !FUSION_FINAL_OUTCOMES.has(String(existingLeadRow.enquiry_outcome ?? '').trim().toLowerCase())
  ) {
    mappedUpdate.enquiry_outcome = FUSION_LOST_OUTCOME;
  }

  // Dealer Studio converted / delivered (the dealer closed the enquiry) arrives as
  // Enquiry Outcome = Retail Order with no status. Read from the post itself, so a
  // repeat of it also corrects a lead an earlier post left wrong.
  //  - The outcome follows the Lead Department: Actioned for Service / Customer Care,
  //    Retail Order otherwise (closedEnquiryOutcome, 24 Nov 2026). An outcome MG
  //    already holds is not written again.
  //  - Like Fusion Won (MG, 17 Nov 2026), a dealer that closed the enquiry has worked
  //    it, so a lead MG still has waiting (Not Contacted / Update Pending) also becomes
  //    Contacted: an outcome never sits with Not Contacted (MG, 24 Nov 2026). A lead MG
  //    has already progressed keeps its own status.
  const dealerStudioClosed = dealerStudio && externalRecord[
    fieldMappings.find((m) => m.source_field === 'enquiry_outcome')?.target_field || DEALER_STUDIO_OUTCOME_TARGET
  ] === DEALER_STUDIO_SALE_OUTCOME;
  if (dealerStudioClosed) {
    const outcome = closedEnquiryOutcome(existingLeadRow);
    if (sameOutcome(existingLeadRow.enquiry_outcome, outcome)) delete mappedUpdate.enquiry_outcome;
    else mappedUpdate.enquiry_outcome = outcome;
    if (!isStatusSync && !hasProgressedBeyondWaiting(existingLeadRow.lead_status)) {
      mappedUpdate.lead_status = FUSION_WON_STATUS;
      isStatusSync = true;
    }
  }

  // A completed test drive (Dealer Studio or Fusion) means the dealer has worked the
  // lead, so a lead whose outcome is Test Drive never stays waiting for the dealer:
  // Not Contacted / Update Pending (MG's status, or the one this post maps to) becomes
  // Contacted (MG, 25 Nov 2026). A lead MG has already progressed (Follow-up, Lost
  // Lead, ...) keeps its status. Read from the post, so a repeat of it also corrects a
  // lead an earlier post left at Not Contacted.
  if (dealerStudio || integration.crm_type === 'FUSION_SD') {
    const outcomeAfter = mappedUpdate.enquiry_outcome !== undefined
      ? mappedUpdate.enquiry_outcome : existingLeadRow.enquiry_outcome;
    const statusAfter = mappedUpdate.lead_status !== undefined
      ? mappedUpdate.lead_status : existingLeadRow.lead_status;
    if (
      testDriveInPost &&
      String(outcomeAfter ?? '').trim().toLowerCase() === 'test drive' &&
      !hasProgressedBeyondWaiting(statusAfter)
    ) {
      mappedUpdate.lead_status = TEST_DRIVE_STATUS;
      isStatusSync = true;
    }
  }

  // Activity-based Follow-up 1 / 2 (Dealer Studio, MG approval 27 Nov 2026; rules in
  // dealerActivityFollowUp.js). A status the dealer really set in this post (working,
  // lost, invalid) or one the rules above set (a sale or a completed test drive moves a
  // waiting lead to Contacted) wins. Otherwise the dealer's activities move a lead MG
  // still has waiting to Follow-up 1 (first activity) or Follow-up 2 (second), and a
  // Follow-up 1 lead to Follow-up 2. Forward only: Dealer Studio re-posting its
  // unchanged "new" status never moves a Follow-up lead back to Not Contacted.
  let activityTrigger = null;
  if (dealerStudio && isDealerStudioActivityFollowUpEnabled()) {
    const postStatus = isStatusSync ? mappedUpdate.lead_status : undefined;
    const dealerSetStatus = postStatus !== undefined && !dealerActivityFollowUp.isWaitingStatus(postStatus);
    const summary = externalRecord[dealerActivityFollowUp.ACTIVITY_FOLLOW_UP];
    const target = !dealerSetStatus && summary
      ? dealerActivityFollowUp.followUpTarget(existingLeadRow.lead_status, summary.count) : null;
    if (target) {
      mappedUpdate.lead_status = target;
      isStatusSync = true;
      activityTrigger = dealerActivityFollowUp.followUpTrigger(summary, existingLeadRow.lead_status, target);
    } else if (!dealerSetStatus && postStatus !== undefined
      && dealerActivityFollowUp.isActivityFollowUpStatus(existingLeadRow.lead_status)) {
      delete mappedUpdate.lead_status;
      isStatusSync = false;
    }
  }

  // Once Unhappy 10 has raised Unattended Alert, a repeated dealer
  // acknowledgement / Not Contacted snapshot is still "no action". Daily
  // reconciliation must not roll MG backwards to Not Contacted and erase the
  // breach. A genuinely progressed status (Follow-up, Contacted, outcome,
  // etc.) is allowed through and clears the held mapping on success.
  if (
    mapping.sync_status === 'SLA_BREACH' &&
    mappedUpdate.lead_status !== undefined &&
    pathPolicy.isWaitingForDealerActionStatus(mappedUpdate.lead_status)
  ) {
    delete mappedUpdate.lead_status;
    isStatusSync = false;
    if (Object.keys(mappedUpdate).length === 0) {
      return { skipped: true, reason: 'SLA_BREACH_STILL_UNACTIONED' };
    }
  }

  if (Object.keys(mappedUpdate).length === 0 && integration.crm_type === 'DEALER_STUDIO' && !isStatusSync) {
    const dateOnly = await stampTestDriveDateOnly(catalystApp, {
      integration, mapping, externalLeadId, externalRecord, existingLeadRow, requestReference, zohoCrmService,
    });
    if (dateOnly) return dateOnly;
    return formattingOnlyDropped > 0
      ? { skipped: true, reason: 'NO_CHANGES' }
      : { skipped: true, reason: 'OUTCOME_NOT_MOVED_BACKWARDS' };
  }

  // Only an echoed name came in (any CRM): nothing changed, nothing is wrong.
  if (Object.keys(mappedUpdate).length === 0 && formattingOnlyDropped > 0 && !isStatusSync) {
    return { skipped: true, reason: 'NO_CHANGES' };
  }

  if (Object.keys(mappedUpdate).length === 0) {
    await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'FIELD_MAPPING_INVALID',
      request_reference: requestReference,
    });
    const err = new Error('Webhook payload produced no mapped fields to update');
    err.code = 'FIELD_MAPPING_INVALID';
    throw err;
  }

  // Never persist locally what MG's CRM cannot store. A field that lives
  // in our `leads` mirror but not in Zoho reads as a change on the next
  // syncLeads() run, which re-pushes to the dealer and restarts the loop.
  const unwritableFields = Object.keys(mappedUpdate).filter((k) => !isZohoWritableInternalField(k));
  if (unwritableFields.length > 0) {
    logger.info(
      'crmIntegrationService',
      `Dropping dealer field(s) with no MG CRM destination for lead ${mapping.zoho_lead_id}: ${unwritableFields.join(', ')}`
    );
    unwritableFields.forEach((k) => { delete mappedUpdate[k]; });
  }

  if (Object.keys(mappedUpdate).length === 0) {
    return { skipped: true, reason: 'NO_WRITABLE_FIELDS' };
  }

  const { allowed: ownedUpdate, conflicts } = pathPolicy.partitionInboundByOwnership(
    mappedUpdate,
    existingLeadRow
  );

  // Keep only true changes. This is important for generic full-record
  // webhooks: a no-op write to MG would trigger its watch channel and
  // recreate the loop even though the values did not change.
  const internalUpdate = Object.fromEntries(
    Object.entries(ownedUpdate).filter(([key, value]) =>
      String(existingLeadRow[key] ?? '') !== String(value ?? '')
    )
  );

  // Happy 2 is a status change. A dealer that re-posts its unchanged status
  // with a field edit (Dealer Studio sends the whole record every time) is
  // only a data sync, Happy 5: the status was dropped above as no change.
  if (isStatusSync && internalUpdate.lead_status === undefined) {
    isStatusSync = false;
  }

  const fieldChanges = Object.keys(internalUpdate)
    .map((key) => ({
      field: key,
      from: existingLeadRow ? (existingLeadRow[key] ?? '') : '',
      to: internalUpdate[key] ?? '',
      ...(key === 'lead_status' ? {
        raw_dealer_value: rawDealerStatus,
        dealer_changed_at: externalRecord.Modified_Time || externalRecord.modified_at || null,
        received_at: new Date().toISOString(),
        // Why an activity moved the status (trigger, activity_count, activities[]).
        ...(activityTrigger || {}),
      } : {}),
      ...(key === 'enquiry_outcome' && fusionDealerStatus ? {
        raw_dealer_value: fusionDealerStatus,
        received_at: new Date().toISOString(),
      } : {}),
    }))
    .filter((change) => String(change.from) !== String(change.to));

  if (conflicts.length > 0) {
    const safeConflicts = conflicts.map(({ field, mgValue, dealerValue }) => ({
      field,
      from: pathPolicy.maskSensitiveValue(field, mgValue),
      to: pathPolicy.maskSensitiveValue(field, dealerValue),
      decision: 'MG value retained; dealer value held by ownership policy',
    }));
    const conflictChanges = JSON.stringify(safeConflicts);
    // A replay meets the same conflict again: one Unhappy 6 for it is enough.
    const alreadyLogged = replay && await hasOwnershipConflictLog(catalystApp, integration, externalLeadId, conflictChanges);
    if (!alreadyLogged) await writeLog(catalystApp, {
      integration_id: integration.ROWID,
      dealer_code: integration.dealer_code,
      direction: 'EXTERNAL_CRM_TO_ZOHO',
      operation: 'UPDATE_LEAD',
      zoho_lead_id: mapping.zoho_lead_id,
      external_lead_id: externalLeadId,
      status: 'FAILED',
      error_message: 'OWNERSHIP_CONFLICT',
      request_reference: requestReference,
      field_changes: conflictChanges,
    }, {
      scenarioCode: 'Unhappy 6',
      notify: mapping.last_error !== 'OWNERSHIP_CONFLICT',
      leadRow: existingLeadRow,
      reason: `Dealer attempted to change MG-owned field(s): ${conflicts.map((item) => item.field).join(', ')}`,
    });
  }

  if (Object.keys(internalUpdate).length === 0) {
    if (conflicts.length > 0) {
      await markMappingHeld(catalystApp, mapping.ROWID, 'OWNERSHIP_CONFLICT');
      return { skipped: true, held: true, reason: 'OWNERSHIP_CONFLICT', scenarioCode: 'Unhappy 6' };
    }
    // Already Lost in MG, and Fusion sends Lost again with a (new or
    // corrected) reason: the reason is still written, and only the reason.
    // The status, the mirror and the echo marker are left as they are, so
    // nothing is sent back to the dealer.
    const lostOnly = mappedUpdate.lead_status === 'Lost Lead'
      ? fusionLostReasonFields(externalRecord?.[FUSION_LOST_DETAIL]) : {};
    if (Object.keys(lostOnly).length > 0) {
      await zohoCrmService.updateOemLead(mapping.zoho_lead_id, lostOnly);
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'SUCCESS',
        request_reference: requestReference,
        field_changes: JSON.stringify([lostReasonChange(externalRecord[FUSION_LOST_DETAIL], lostOnly)]),
      }, { scenarioCode: 'Happy 2', leadRow: existingLeadRow });
      return { ok: true, reason: 'LOST_REASON_UPDATED', zohoLeadId: mapping.zoho_lead_id };
    }
    const dateOnly = await stampTestDriveDateOnly(catalystApp, {
      integration, mapping, externalLeadId, externalRecord, existingLeadRow, requestReference, zohoCrmService,
    });
    if (dateOnly) return dateOnly;
    return { skipped: true, reason: 'NO_CHANGES' };
  }

  // ECHO GUARD (inbound). Compare the post-update internal business
  // state—not the dealer's transport envelope—with the last outbound
  // fingerprint. Both directions now hash the same field names/values.
  const projectedFingerprint = leadFingerprintService.computeProjectedInboundFingerprint(
    existingLeadRow,
    internalUpdate,
    fieldMappings
  );
  if (
    mapping.last_sync_direction === 'ZOHO_TO_EXTERNAL_CRM' &&
    mapping.last_sync_source_hash === projectedFingerprint
  ) {
    logger.info(
      'crmIntegrationService',
      `Inbound echo suppressed for lead ${mapping.zoho_lead_id} (dealer ${integration.dealer_code}) — identical to the state we just pushed.`
    );
    return { skipped: true, reason: 'ECHO_SUPPRESSED_INBOUND' };
  }

  const firstActionTimeline = [];
  const zohoApiFields = {
    ...toZohoApiFields(internalUpdate),
    // A replayed event dates the action when it happened, not when it is
    // processed (OEM review 4.2).
    ...(await leadActivityDateFields(zohoCrmService, mapping.zoho_lead_id, internalUpdate, inboundEventTime(externalRecord) || new Date(), {
      // When the dealer's test drive actually happened, if the webhook said.
      testDriveAt: pathPolicy.parseTimestamp(externalRecord?.[TEST_DRIVE_AT]),
      // Dealer Studio: a Completed test drive in the post dates it whatever the outcome.
      testDriveCompleted: integration.crm_type === 'DEALER_STUDIO' && externalRecord?.[TEST_DRIVE_COMPLETED] === true,
      // An activity that moved the lead on: the First Action Date is its day.
      firstActionAt: activityTrigger
        ? pathPolicy.parseTimestamp(externalRecord[dealerActivityFollowUp.ACTIVITY_FOLLOW_UP]?.first?.at) : null,
      // First Action Date moved back to an earlier test drive: shown on the lead timeline.
      timeline: firstActionTimeline,
    })),
    ...(internalUpdate.lead_status === 'Lost Lead' ? fusionLostReasonFields(externalRecord?.[FUSION_LOST_DETAIL]) : {}),
  };
  if (zohoApiFields.Reason_for_Lost) fieldChanges.push(lostReasonChange(externalRecord[FUSION_LOST_DETAIL], zohoApiFields));
  if (integration.crm_type === 'DEALER_STUDIO' && zohoApiFields.Test_Drive_Date) {
    fieldChanges.push(testDriveDateChange(zohoApiFields.Test_Drive_Date));
  }
  fieldChanges.push(...firstActionTimeline);

  // Tracked separately from the try/catch below: MG's live Zoho record is
  // the system of record, and once updateOemLead() resolves, that write
  // genuinely happened. A failure in either of the two LOCAL bookkeeping
  // writes that follow (the leads-table mirror, or the lead_integrations
  // mapping row) must never be reported as "MG CRM could not be updated"
  // — that was a real bug: the single catch below used to treat every
  // exception from this whole block identically, so a transient local
  // datastore blip right after a successful MG write produced a false
  // Unhappy 4 "Transport failure" alert and left the record queued for
  // replay under a factually wrong reason.
  
  let mgWriteSucceeded = false;

  try {
    await zohoCrmService.updateOemLead(mapping.zoho_lead_id, zohoApiFields);
    mgWriteSucceeded = true;

    const localLeadRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID FROM ${LEADS_TABLE} WHERE crm_record_id = '${safeQuoteForZcql(mapping.zoho_lead_id)}' LIMIT 1`
    );
    if (localLeadRows.length > 0) {
      await catalystApp.datastore().table(LEADS_TABLE).updateRow({
        ROWID: localLeadRows[0][LEADS_TABLE].ROWID,
        ...internalUpdate,
        last_synced_at: toCatalystDateTime(),
      });
    }

    await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
      ROWID: mapping.ROWID,
      last_synced_at: toCatalystDateTime(),
      // KEEP_OUTBOUND_RETRY_ON_INBOUND (Q33): an MG change still waiting for
      // its outbound retry is not in the dealer's record, so the mapping keeps
      // its retry state, and no echo marker is written: the retry must send
      // MG's state, not be skipped as an echo of the dealer's.
      ...(keepsPendingOutboundRetry(mapping) ? {} : {
        // The accepted fields were applied, so the record is in sync. A held
        // protected field (Unhappy 6) is recorded in last_error so its alert
        // is not repeated, without marking the whole record as held.
        sync_status: 'SYNCED',
        last_sync_direction: 'EXTERNAL_CRM_TO_ZOHO',
        // Same canonical internal-state fingerprint the outbound side
        // computes, so the outbound echo guard can recognise this state.
        last_sync_source_hash: leadFingerprintService.computeProjectedInboundFingerprint(
          existingLeadRow, internalUpdate, fieldMappings
        ),
        last_error: conflicts.length > 0 ? 'OWNERSHIP_CONFLICT' : '',
      }),
    });
    // A dealer change reached MG: the dealer acted (Batch 7), at the event's time.
    await stampDealerActionClock(catalystApp, mapping.ROWID, inboundEventTime(externalRecord) || new Date());

    // FUSION_CHANGES_ONLY_PATCH (Batch 10, field ownership): Fusion already
    // holds what the dealer just changed, so record it as sent; a later MG
    // edit of another field then does not re-send it over the dealer's value.
    if (sentPayloadSnapshot.usesChangesOnlyPatch(integration)) {
      await recordDealerChangeAsSent(
        catalystApp, integration, mapping, { ...existingLeadRow, ...internalUpdate }, internalUpdate, fieldMappings, statusMappings
      );
    }

    // Always record what WAS applied (Happy 2 / Happy 5), even when the same
    // dealer edit also touched a protected field — that part is its own
    // Unhappy 6 entry above. Previously a mixed edit logged only the
    // Unhappy 6, so the synchronised fields never reached the timeline.
    {
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'SUCCESS',
        request_reference: requestReference,
        field_changes: fieldChanges.length > 0 ? JSON.stringify(fieldChanges) : null,
      }, {
        isStatusSync,
        leadStatusValue: internalUpdate.lead_status,
        rawDealerStatus,
        notify: pathPolicy.classifyDealerStatus(rawDealerStatus)?.code === 'Unhappy 9',
        leadRow: existingLeadRow,
        reason: pathPolicy.classifyDealerStatus(rawDealerStatus)?.code === 'Unhappy 9'
          ? `Dealer classified the enquiry as "${rawDealerStatus}"; MG status set to "Not Qualified".`
          : undefined,
      });
    }

    // In-app notification for admins: which dealer changed which lead, and
    // exactly what changed (status and any other field). Never allowed to
    // fail the sync itself.
    try {
      const note = buildLeadChangeNotification({
        dealerCode: integration.dealer_code,
        leadRow: existingLeadRow,
        fieldChanges,
      });
      if (note) {
        await notifyAdmins(catalystApp, {
          ...note,
          relatedLeadId: existingLeadRow?.ROWID,
          relatedDealerCode: integration.dealer_code,
        });
      }
    } catch (notifyErr) {
      logger.error('crmIntegrationService', `Change notification failed for lead ${mapping.zoho_lead_id}`, notifyErr);
    }

    return {
      ok: true,
      zohoLeadId: mapping.zoho_lead_id,
      scenarioCode: isStatusSync ? (pathPolicy.classifyDealerStatus(rawDealerStatus)?.code || 'Happy 2') : 'Happy 5',
      conflicts,
    };
  } catch (err) {
    // Transport (MG unreachable, token, rate limit, 5xx) is retried by
    // the replay sweep; validation (MG refused the values) is held for
    // correction. The register requires the reason to say which.
    //
    // mgWriteSucceeded distinguishes a THIRD case this single catch used
    // to conflate with the other two: updateOemLead() already succeeded
    // (MG's live record is correct) and the exception came from the
    // local leads-table mirror or lead_integrations bookkeeping instead.
    // That must never be logged/alerted as "MG CRM could not be updated"
    // — it wasn't. Still safe to let it flow through the same retry path
    // below: replayInboundLead re-fetches the dealer's CURRENT record
    // rather than resending this payload, and re-applying the same
    // already-correct values to MG again is a no-op, not a risk.
    const category = mgWriteSucceeded
      ? 'LOCAL_BOOKKEEPING'
      : (err.writeBackCategory === 'VALIDATION' ? 'VALIDATION' : 'TRANSPORT');
    const failureKey = `MG_WRITE_BACK_FAILED:${category}`;
    if (!replay) {
      const dealerValues = Object.entries(internalUpdate)
        .map(([key, value]) => `${key}="${pathPolicy.maskSensitiveValue(key, value)}"`)
        .join(', ');
      await writeLog(catalystApp, {
        integration_id: integration.ROWID,
        dealer_code: integration.dealer_code,
        direction: 'EXTERNAL_CRM_TO_ZOHO',
        operation: 'UPDATE_LEAD',
        zoho_lead_id: mapping.zoho_lead_id,
        external_lead_id: externalLeadId,
        status: 'FAILED',
        error_message: `${failureKey}: ${err.message || 'ZOHO_UPDATE_FAILED'}`.slice(0, 500),
        request_reference: requestReference,
        field_changes: fieldChanges.length > 0 ? JSON.stringify(fieldChanges) : null,
      }, {
        scenarioCode: 'Unhappy 4',
        scenarioMessage: category === 'VALIDATION'
          ? 'Validation failure at MG — dealer update refused by MG CRM; held for correction'
          : category === 'LOCAL_BOOKKEEPING'
          ? 'MG CRM was updated successfully, but the local Lead Exchange record failed to sync afterward; retrying automatically'
          : 'Transport failure — MG CRM could not be updated; retrying automatically',
        notify: mapping.last_error !== failureKey,
        leadRow: existingLeadRow,
        reason: category === 'LOCAL_BOOKKEEPING'
          ? `MG CRM was updated successfully (${dealerValues}), but recording that locally failed: ${err.message || 'local bookkeeping write failed.'}`
          : `${category === 'VALIDATION' ? 'Validation' : 'Transport'} failure writing dealer update to MG (${dealerValues}): ${err.message || 'MG CRM write-back failed.'}`,
      });
      try {
        await catalystApp.datastore().table(LEAD_INTEGRATIONS_TABLE).updateRow({
          ROWID: mapping.ROWID,
          last_error: failureKey,
          last_attempted_at: toCatalystDateTime(),
        });
      } catch (markErr) {
        logger.error('crmIntegrationService', `Failed to record write-back failure on mapping ${mapping.ROWID}`, markErr);
      }
    }
    const wrapped = new Error(err.message);
    wrapped.code = 'ZOHO_UPDATE_FAILED';
    wrapped.writeBackCategory = category;
    throw wrapped;
  }
}

module.exports = {
  resolveInboundRecord,
  READ_FUSION_STATUS_FIELDS,
  unreadFusionStatusFields,
  mappedExternalLeadIds,
  zohoLeadIdsForExternal,
  leadIdsByProviderId,
  TEST_DRIVE_LOG_ITEMS,
  dealerStudioTestDriveLogLine,
  processInboundWebhookForDealerStudio,
  processInboundWebhook,
  processInboundWebhookForZohoCrm,
  replayInboundLead,
  canReplayFromStoredEvents,
  STORED_EVENTS_TO_SCAN,
  setDealerStudioClaimRetryDelays,
  CLAIM_WAIT_CRM_TYPES,
  storedEventTime,
  replayInboundLeadFromStoredEvent,
  processResolvedInboundLead,
  recordDealerChangeAsSent,
  recordFusionDealerStatus,
  keepFusionStatusAhead,
  OUTBOUND_PENDING_STATES,
  keepsPendingOutboundRetry,
  FUSION_UNAPPLIED_STATUSES,
  FUSION_WON_OUTCOME,
  FUSION_WON_STATUS,
  TEST_DRIVE_STATUS,
  ACTIONED_OUTCOME,
  ACTIONED_DEPARTMENTS,
  OUTCOME_ALIASES,
  closedEnquiryOutcome,
  sameOutcome,
  FUSION_LOST_STATUS,
  FUSION_LOST_OUTCOME,
  FUSION_FINAL_OUTCOMES,
  hasProgressedBeyondWaiting,
  isCurrentOutboundStatus,
  EVENT_TIME_FUTURE_TOLERANCE_MS,
  inboundEventTime,
  lastAppliedInboundEventTime,
  recordAppliedInboundEventTime,
  attemptInboundLeadUpdate,
  attemptInboundLeadUpdateCore,
};
