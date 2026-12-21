'use strict';

/**
 * outboundPayloadBuilder.js
 * -----------------------------------------------------------------------
 * Builds the payload sent to a dealer's CRM from an MG lead row (field and
 * status mappings plus each CRM's payload rules), and validates that an
 * integration's configuration can produce one. No I/O. Moved out of
 * crmIntegrationService.js unchanged; it still re-exports buildOutboundPayload.
 */

const { applyAutoPlayPayloadRules } = require('./adapters/autoPlayPayload');
const { applyIndiqatorPayloadRules } = require('./adapters/indiqatorPayload');
const { applyStarAutoPayloadRules } = require('./adapters/starAutoPayload');
const { applyDigitalDealerPayloadRules } = require('./adapters/digitalDealerPayload');
const { applyDealerStudioPayloadRules } = require('./adapters/dealerStudioPayload');
const leadMappingService = require('./leadMappingService');
const pathPolicy = require('./pathPolicyService');

const FUSION_LOST_STATUSES = new Set(['lost', 'prospect lost']);

/**
 * Fusion SD only (audit H1, FUSION_REMEDIATION_PLAN.md Batch 4):
 * - a boolean field goes out as true or false; an unknown or unreadable
 *   value is left out, which Fusion records as "unstated", never as false;
 * - a create leaves out optional fields that are empty (an update still
 *   sends them: clearing a value is Batch 10's change);
 * - lostReason goes out only with a lost status, which is the only time
 *   Fusion applies it, and only when it has a value.
 */
function applyFusionPayloadRules(payload, fieldMappings, operation) {
  fieldMappings
    .filter((mapping) => mapping.data_type === 'boolean' && Object.hasOwn(payload, mapping.target_field))
    .forEach((mapping) => {
      const value = leadMappingService.parseTriState(payload[mapping.target_field]);
      if (value === undefined) delete payload[mapping.target_field];
      else payload[mapping.target_field] = value;
    });

  if (operation === 'CREATE_LEAD') {
    Object.keys(payload).forEach((key) => {
      const value = payload[key];
      if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
        delete payload[key];
      }
    });
  }

  if (Object.hasOwn(payload, 'lostReason')) {
    const statusField = fieldMappings.find((mapping) => mapping.source_field === 'lead_status')?.target_field;
    const fusionStatus = statusField ? pathPolicy.normalizeStatus(payload[statusField]) : '';
    if (!FUSION_LOST_STATUSES.has(fusionStatus) || !String(payload.lostReason ?? '').trim()) {
      delete payload.lostReason;
    }
  }
  return payload;
}

function buildOutboundPayload(leadRow, fieldMappings, statusMappings, { crmType, operation } = {}) {
  // lead_status must be transformed exactly once, into the target field
  // selected by the admin. The previous implementation first copied the
  // raw value through the field map and then wrote the translated value to
  // a hard-coded `status` key, producing two contradictory fields.
  const normalizedLead = {
    ...leadRow,
    // The workbook calls this Inquiry ID. Some existing MG rows only
    // have Zoho's immutable record id, which is still a safe idempotency
    // key and must not make an otherwise valid enquiry disappear.
    enquiry_id: leadRow.enquiry_id || leadRow.crm_record_id,
    // Computed sources a field mapping may use (enquiry_channel,
    // lead_origin); unused unless a mapping names them.
    ...leadMappingService.deriveSourceFields(leadRow),
  };
  const payload = leadMappingService.mapZohoLeadToExternal(
    normalizedLead,
    fieldMappings,
    { excludeSourceFields: ['lead_status'] }
  );
  const statusFieldMapping = fieldMappings.find((mapping) => mapping.source_field === 'lead_status');
  // Update Pending, Dealer Unavailable and Unattended Alert are MG-only
  // workflow states. The approved register gives them no dealer value, so
  // inventing one would either fail the dealer picklist or falsely imply a
  // dealer action. The configured status field is still required so inbound
  // dealer lifecycle values can be identified and translated. A status mapped
  // only dealer -> MG (inbound-only) has no dealer value either.
  if (
    leadRow.lead_status &&
    statusFieldMapping &&
    !pathPolicy.isMgOnlyStatusFor(leadRow.lead_status, crmType) &&
    !leadMappingService.isInboundOnlyStatus(leadRow.lead_status, statusMappings)
  ) {
    payload[statusFieldMapping.target_field] = leadMappingService.mapStatus(
      leadRow.lead_status,
      statusMappings,
      'ZOHO_TO_EXTERNAL'
    );
  }

  // Lead outcome (CRM fields for Exchange, Fusion SD Map, 28 Oct 2026): an
  // order outcome is Won at Fusion and a Lost outcome is Lost, whatever the
  // lead's status maps to. Test Drive and Outcome Pending leave the status.
  const outcomeStatus = crmType === 'FUSION_SD' && FUSION_OUTCOME_STATUS[String(leadRow.enquiry_outcome || '').trim().toLowerCase()];
  if (outcomeStatus && statusFieldMapping) payload[statusFieldMapping.target_field] = outcomeStatus;

  if (crmType === 'FUSION_SD') applyFusionPayloadRules(payload, fieldMappings, operation);
  if (crmType === 'DEALER_STUDIO') return applyDealerStudioPayloadRules(payload, normalizedLead, fieldMappings);
  if (crmType === 'AUTOPLAY') return applyAutoPlayPayloadRules(payload, normalizedLead, fieldMappings);
  if (crmType === 'INDIQATOR') return applyIndiqatorPayloadRules(payload, normalizedLead, fieldMappings);
  if (crmType === 'STAR_AUTO') return applyStarAutoPayloadRules(payload, normalizedLead, fieldMappings);
  if (crmType === 'DIGITAL_DEALER') return applyDigitalDealerPayloadRules(payload, normalizedLead, fieldMappings);
  return payload;
}

// MG's labels and stored values (Retail Order = Purchase, On-Sold Demo =
// On-Sold; MG Leads.Enquiry_Outcome, 28 Oct 2026).
const FUSION_OUTCOME_STATUS = Object.freeze({
  'retail order': 'Won',
  purchase: 'Won',
  'fleet order': 'Won',
  'on-sold demo': 'Won',
  'on-sold': 'Won',
  lost: 'Lost',
});

function validateIntegrationConfiguration(integration, fieldMappings, statusMappings, leadStatus) {
  const missingConfig = [];
  if (!integration?.base_url) missingConfig.push('base_url');
  if (!integration?.create_lead_endpoint) missingConfig.push('create_lead_endpoint');
  // Fusion SD and Dealer Studio derive their update path from the create
  // endpoint (the adapters' updatePath), so they never use this field.
  if (!integration?.update_lead_endpoint && !['FUSION_SD', 'DEALER_STUDIO', 'AUTOPLAY', 'INDIQATOR', 'STAR_AUTO', 'DIGITAL_DEALER'].includes(integration?.crm_type)) {
    missingConfig.push('update_lead_endpoint');
  }
  // AutoPlay: the dealer's AutoPlay dealer and Test Drive campaign ids are sent
  // with every lead (autoPlayAdapter.dealerIds).
  if (integration?.crm_type === 'AUTOPLAY') {
    if (!/^\d+$/.test(String(integration.autoplay_dealer_id ?? '').trim())) missingConfig.push('autoplay_dealer_id');
    if (!/^\d+$/.test(String(integration.autoplay_campaign_id ?? '').trim())) missingConfig.push('autoplay_campaign_id');
  }
  // Indiqator: every lead goes to the dealer's Indiqator department (a UUID).
  if (integration?.crm_type === 'INDIQATOR' &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(integration.indiqator_department_id ?? '').trim())) {
    missingConfig.push('indiqator_department_id');
  }

  const configuredSources = new Set(
    fieldMappings
      .filter((row) => row.source_field && row.target_field)
      .map((row) => row.source_field)
  );
  leadMappingService.missingDeliveryMappingFields([...configuredSources], integration?.crm_type).forEach((field) => {
    missingConfig.push(`field:${field}`);
  });

  if (
    leadStatus &&
    !pathPolicy.isMgOnlyStatusFor(leadStatus, integration?.crm_type) &&
    !leadMappingService.isInboundOnlyStatus(leadStatus, statusMappings)
  ) {
    try {
      leadMappingService.mapStatus(leadStatus, statusMappings, 'ZOHO_TO_EXTERNAL');
    } catch (_) {
      missingConfig.push(`status:${leadStatus}`);
    }
  }

  return { valid: missingConfig.length === 0, missingConfig };
}

module.exports = {
  FUSION_LOST_STATUSES,
  applyFusionPayloadRules,
  buildOutboundPayload,
  FUSION_OUTCOME_STATUS,
  validateIntegrationConfiguration,
};
