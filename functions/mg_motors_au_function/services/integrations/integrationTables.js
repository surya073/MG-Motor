'use strict';

/**
 * integrationTables.js
 * -----------------------------------------------------------------------
 * Data Store table names used by the lead exchange sync engine, and the one
 * escaping helper for values interpolated into ZCQL string literals.
 */

const DEALERS_TABLE = 'dealers';
const DEALER_INTEGRATIONS_TABLE = 'dealer_integrations';
const FIELD_MAPPINGS_TABLE = 'integration_field_mappings';
const STATUS_MAPPINGS_TABLE = 'integration_status_mappings';
const LEAD_INTEGRATIONS_TABLE = 'lead_integrations';
const INTEGRATION_LOGS_TABLE = 'integration_logs';
const WEBHOOK_EVENTS_TABLE = 'webhook_events';
const LEADS_TABLE = 'leads';

function safeQuoteForZcql(value) {
  // Defensive escaping for values interpolated into ZCQL string literals
  // (dealer codes / lead ids are expected to be simple codes, but this guards
  // against a stray apostrophe breaking the query or, worse, enabling injection).
  return String(value).replace(/'/g, "''");
}

module.exports = {
  DEALERS_TABLE,
  DEALER_INTEGRATIONS_TABLE,
  FIELD_MAPPINGS_TABLE,
  STATUS_MAPPINGS_TABLE,
  LEAD_INTEGRATIONS_TABLE,
  INTEGRATION_LOGS_TABLE,
  WEBHOOK_EVENTS_TABLE,
  LEADS_TABLE,
  safeQuoteForZcql,
};
