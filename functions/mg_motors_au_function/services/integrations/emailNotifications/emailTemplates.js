'use strict';

/**
 * emailTemplates.js
 * -----------------------------------------------------------------------
 * Notification templates for email-only dealer CRMs, keyed by the CRM's name as
 * the dealer integration's crm_name gives it, lower-cased with spaces removed
 * ("DealerSocket" -> "dealersocket").
 *
 * EMPTY ON PURPOSE. A template is written only from a real notification sample
 * of that CRM (the DealerSocket screen-share, Dec 2026), tested with
 * POST /cron/email-notification-preview, and only then added here. Nothing about
 * what DealerSocket, AutoGate or Voyager emails is assumed.
 */

const TEMPLATES = Object.freeze({
  // dealersocket: { ... },   // pending a real DealerSocket notification
  // autogate: { ... },       // pending a real AutoGate notification
  // voyager: { ... },        // pending a real Voyager notification
});

function templateKey(crmName) {
  return String(crmName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function templateFor(integration) {
  return TEMPLATES[templateKey(integration?.crm_name)] || null;
}

module.exports = { templateFor, templateKey, TEMPLATES };
