'use strict';

const express = require('express');
const catalyst = require('zcatalyst-sdk-node');
const logger = require('../utils/logger');
const crmIntegrationService = require('../services/integrations/crmIntegrationService');
const integrationRepository = require('../services/integrations/integrationRepository');
const integrationLogService = require('../services/integrations/integrationLogService');
const integrationAuthService = require('../services/integrations/integrationAuthService');
const { findTargetFieldProblem, missingDeliveryMappingFields } = require('../services/integrations/leadMappingService');
const { assertSafeUrl } = require('../services/integrations/adapters/genericRestAdapter');
const fusionSdOAuthHelper = require('../services/integrations/adapters/fusionSdOAuthHelper');
const autoPlayAdapter = require('../services/integrations/adapters/autoPlayAdapter');
const indiqatorAdapter = require('../services/integrations/adapters/indiqatorAdapter');
const starAutoAdapter = require('../services/integrations/adapters/starAutoAdapter');
const digitalDealerAdapter = require('../services/integrations/adapters/digitalDealerAdapter');
const { describeWebhook } = require('../services/integrations/webhookInfoService');
const zohoCrmOAuthHelper = require('../services/integrations/adapters/zohoCrmOAuthHelper');
const { assertZohoEndpoint } = require('../services/integrations/adapters/zohoEndpointPolicy');
const { isValidLeadId } = require('../services/integrations/adapters/fusionSdAdapter');
const { requireAdminRole } = require('../middleware/requireAdminRole');
const { requireAdminOrViewRole } = require('../middleware/requireAdminOrViewRole');
const oemPicklistService = require('../services/oemPicklistService');
const pathPolicy = require('../services/integrations/pathPolicyService');
const { signingSecretProblem } = require('../services/integrations/webhookVerificationService');

const dealerPushQueueService = require('../services/integrations/dealerPushQueueService');
const integrationRemovalService = require('../services/integrations/integrationRemovalService');
const dealerListCache = require('../services/dealerListCache');

const crypto = require('crypto');

const router = express.Router();

function statusDirection(value) {
  const normalized = String(value || '').trim().toUpperCase();
  if (['ZOHO_TO_EXTERNAL', 'ZOHO_TO_EXTERNAL_CRM'].includes(normalized)) return 'ZOHO_TO_EXTERNAL';
  if (['EXTERNAL_TO_ZOHO', 'EXTERNAL_CRM_TO_ZOHO'].includes(normalized)) return 'EXTERNAL_TO_ZOHO';
  return '';
}

function isForwardStatusRow(row) {
  const direction = statusDirection(row?.direction);
  return !direction || direction === 'ZOHO_TO_EXTERNAL';
}

function isReverseStatusRow(row) {
  return statusDirection(row?.direction) === 'EXTERNAL_TO_ZOHO';
}

function sameStatus(left, right) {
  return pathPolicy.normalizeStatus(left) === pathPolicy.normalizeStatus(right);
}

function safeConfig(integration) {
  if (!integration) return null;
  const { ROWID, dealer_code, integration_type, crm_type, crm_name, base_url, auth_type,
    create_lead_endpoint, update_lead_endpoint, http_method, update_http_method,
     oauth_accounts_domain, webhook_enabled, webhook_id_field, outbound_enabled, inbound_enabled, push_enabled, push_from_at,
    dealership_slug, dealership_location_id, status, last_tested_at, last_sync_at,
    autoplay_dealer_id, autoplay_yard_id, autoplay_source_id, autoplay_campaign_id, indiqator_department_id } = integration;
  return { ROWID, dealer_code, integration_type, crm_type, crm_name, base_url, auth_type,
    create_lead_endpoint, update_lead_endpoint, http_method, update_http_method,
    oauth_accounts_domain, webhook_enabled, webhook_id_field, outbound_enabled, inbound_enabled, push_enabled, push_from_at,
    dealership_slug, dealership_location_id, status, last_tested_at, last_sync_at,
    autoplay_dealer_id, autoplay_yard_id, autoplay_source_id, autoplay_campaign_id, indiqator_department_id };
}

const { registerDealerWatchChannel } = require('../services/zohoWebhookService');

router.post('/:dealerCode/register-webhook', requireAdminRole, async (req, res) => {
  try {
    const catalystApp = catalyst.initialize(req);
    const { dealerCode } = req.params;

    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) {
      return res.status(404).json({ error: 'INTEGRATION_NOT_FOUND' });
    }

    const dealer = await crmIntegrationService.findDealerByCode(catalystApp, dealerCode);
    if (!dealer || dealer.sync_status === 'Removed') {
      return res.status(409).json({ error: 'DEALER_NOT_ACTIVE' });
    }
    const result = await registerDealerWatchChannel(catalystApp, integration);
    res.status(200).json({ ok: true, result });
  } catch (err) {
    logger.error('webhookRoutes', 'Manual watch registration failed', err);
    const clientError = [
      'WEBHOOK_AUTH_NOT_CONFIGURED',
      'INVALID_CRM_CONFIGURATION',
      'AUTHENTICATION_FAILED',
    ].includes(err.code);
    res.status(clientError ? 400 : 502).json({
      error: err.code || 'WEBHOOK_REGISTRATION_FAILED',
      message: err.message,
    });
  }
});

router.get('/:dealerCode/integration', requireAdminOrViewRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  try {
    const dealer = await crmIntegrationService.findDealerByCode(catalystApp, dealerCode);
    if (!dealer) return res.status(404).json({ error: 'DEALER_NOT_FOUND' });
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    let hasCredential;
    if (integration.crm_type === 'ZOHO_CRM') {
      const [hasClientId, hasClientSecret, hasRefreshToken] = await Promise.all([
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'OAUTH2_CLIENT_ID'),
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'OAUTH2_CLIENT_SECRET'),
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'OAUTH2_REFRESH_TOKEN'),
      ]);
      hasCredential = hasClientId && hasClientSecret && hasRefreshToken;
    } else if (integration.crm_type === 'FUSION_SD') {
      const [hasAccessKey, hasSecretKey] = await Promise.all([
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'FUSION_ACCESS_KEY'),
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'FUSION_SECRET_KEY'),
      ]);
      hasCredential = hasAccessKey && hasSecretKey;
    } else if (integration.crm_type === 'AUTOPLAY') {
      const [hasClientId, hasClientSecret] = await Promise.all([
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'AUTOPLAY_CLIENT_ID'),
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'AUTOPLAY_CLIENT_SECRET'),
      ]);
      hasCredential = hasClientId && hasClientSecret;
    } else if (integration.crm_type === 'INDIQATOR') {
      const [hasClientId, hasClientSecret] = await Promise.all([
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'INDIQATOR_CLIENT_ID'),
        integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'INDIQATOR_CLIENT_SECRET'),
      ]);
      hasCredential = hasClientId && hasClientSecret;
    } else {
      const credType = integrationAuthService.AUTH_TYPE_TO_CREDENTIAL_TYPE[integration.auth_type];
      hasCredential = credType ? await integrationAuthService.hasCredential(catalystApp, integration.ROWID, credType) : false;
    }
    // Fusion signs its webhooks with a secret the dealer issues (Standard
    // Webhooks). Only whether one is stored is reported, never the value.
    const extra = ['FUSION_SD', 'DEALER_STUDIO'].includes(integration.crm_type)
      ? { hasWebhookSigningSecret: await integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'WEBHOOK_SIGNING_SECRET') }
      : {};
    // AutoPlay posts its updates with the dealer's own WEBHOOK_SECRET (X-Webhook-Token
    // or X-Signature); only whether one exists is reported.
    if (integration.crm_type === 'AUTOPLAY') {
      extra.hasWebhookSecret = await integrationAuthService.hasCredential(catalystApp, integration.ROWID, 'WEBHOOK_SECRET');
    }
    res.json({ integration: safeConfig(integration), hasCredential, ...extra });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `GET integration failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

// The "push leads" switch on the dealer config page. GET reports how many leads are
// queued (created while the switch was off and never sent); PUT turns it off, or on
// with a decision about the queue: { enabled: true, queued: 'push' | 'skip' }.
router.get('/:dealerCode/integration/push-queue', requireAdminOrViewRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const leads = await dealerPushQueueService.listQueuedLeads(catalystApp, integration);
    res.json({ push_enabled: !crmIntegrationService.isDealerPushPaused(integration), ...dealerPushQueueService.queuedSummary(leads) });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `GET push-queue failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.put('/:dealerCode/integration/push', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const { enabled, queued } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'INVALID_REQUEST' });
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    if (integration.status !== 'CONNECTED' && integration.status !== 'ACTIVE') {
      return res.status(400).json({ error: 'INTEGRATION_NOT_CONNECTED' });
    }
    const result = enabled
      ? await dealerPushQueueService.resumePush(catalystApp, integration, { queued })
      : await dealerPushQueueService.pausePush(catalystApp, integration);
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err.code === 'QUEUE_DECISION_REQUIRED') return res.status(409).json({ error: err.code, ...err.queued });
    logger.error('dealerCrmIntegrationRoutes', `PUT push failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

// "Remove connection": deletes the dealer's integration and its configuration
// (integrationRemovalService). The caller must repeat the dealer code as
// confirm_dealer_code, so a stray request cannot remove the wrong dealer.
router.delete('/:dealerCode/integration', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  if (String(req.body?.confirm_dealer_code ?? '').trim() !== dealerCode) {
    return res.status(400).json({ error: 'CONFIRMATION_REQUIRED', message: 'Type the dealer code to confirm.' });
  }
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const result = await integrationRemovalService.removeDealerIntegration(catalystApp, integration);
    fusionSdOAuthHelper.invalidateToken(integration.ROWID);
    zohoCrmOAuthHelper.invalidateToken(integration.ROWID);
    autoPlayAdapter.invalidateToken(integration.ROWID);
    indiqatorAdapter.invalidateToken(integration.ROWID);
    dealerListCache.clear();
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err.code === 'INTEGRATION_HAS_LEADS') {
      return res.status(409).json({
        error: err.code,
        count: err.count,
        message: `${err.count} lead(s) were already sent to this dealer's CRM, so the connection can't be removed. Turn "Push leads" off or switch the dealer to Dealer Portal instead.`,
      });
    }
    if (err.code === 'INTEGRATION_HAS_WATCH_CHANNEL') {
      return res.status(409).json({
        error: err.code,
        message: 'This dealer has a Zoho watch channel registered. Remove the channel first, then remove the connection.',
      });
    }
    logger.error('dealerCrmIntegrationRoutes', `DELETE integration failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

function deriveInboundEnabled(crmType, webhookEnabled) {
  return ['FUSION_SD', 'DEALER_STUDIO'].includes(crmType) ? Boolean(webhookEnabled) : true;
}

/**
 * A dealer base URL that is malformed, not HTTPS, or points at a local or
 * private address is refused when the integration is saved. A host that does
 * not resolve is accepted: assertSafeUrl treats that as an outage rather than
 * a configuration error, and re-checks the URL before every request.
 */
async function unsafeBaseUrlReason(baseUrl) {
  try {
    await assertSafeUrl(baseUrl);
    return null;
  } catch (err) {
    return err.code === 'INVALID_CRM_CONFIGURATION' ? err.message : null;
  }
}

router.put('/:dealerCode/integration', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const body = req.body || {};
  try {
    const dealer = await crmIntegrationService.findDealerByCode(catalystApp, dealerCode);
    if (!dealer) return res.status(404).json({ error: 'DEALER_NOT_FOUND' });
    if (!['PORTAL', 'EXTERNAL_CRM'].includes(body.integration_type)) {
      return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION' });
    }
    const isZohoCrm = body.crm_type === 'ZOHO_CRM';
    const isFusionSd = body.crm_type === 'FUSION_SD';
    const isDealerStudio = body.crm_type === 'DEALER_STUDIO';
    const isAutoPlay = body.crm_type === 'AUTOPLAY';
    if (isAutoPlay && !body.base_url) body.base_url = autoPlayAdapter.DEFAULT_BASE_URL;
    const isIndiqator = body.crm_type === 'INDIQATOR';
    if (isIndiqator && !body.base_url) body.base_url = indiqatorAdapter.DEFAULT_BASE_URL;
    // Star Auto: the API key in X-API-Key (stored as the API_KEY credential). Its
    // test environment has its own base URL, set on the test dealer's connection.
    const isStarAuto = body.crm_type === 'STAR_AUTO';
    if (isStarAuto && !body.base_url) body.base_url = starAutoAdapter.DEFAULT_BASE_URL;
    // Digital Dealer: the API key in X-API-Key (stored as the API_KEY credential).
    // Its base URL comes with the key by secure link, so there is no default.
    const isDigitalDealer = body.crm_type === 'DIGITAL_DEALER';
    if (isZohoCrm && body.integration_type === 'EXTERNAL_CRM' && !body.oauth_accounts_domain) {
      return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION' });
    }
    if (isZohoCrm && body.integration_type === 'EXTERNAL_CRM') {
      for (const [field, kind] of [['base_url', 'api'], ['oauth_accounts_domain', 'accounts']]) {
        try { assertZohoEndpoint(body[field], kind); } catch (err) {
          return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field, message: err.message });
        }
      }
    }
    if (body.integration_type === 'EXTERNAL_CRM' && body.base_url) {
      const reason = await unsafeBaseUrlReason(body.base_url);
      if (reason) {
        return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field: 'base_url', message: reason });
      }
    }
    // Checked before anything is written (Batch 5 review): a malformed
    // whsec_ secret would make every Fusion webhook fail with 401.
    if (isFusionSd && String(body.fusion_webhook_signing_secret || '').trim()) {
      const secretProblem = signingSecretProblem(body.fusion_webhook_signing_secret);
      if (secretProblem) {
        return res.status(400).json({
          error: 'INVALID_CRM_CONFIGURATION', field: 'fusion_webhook_signing_secret', message: secretProblem,
        });
      }
    }
    if (isDealerStudio && String(body.webhook_signing_secret || '').trim().length > 512) {
      return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field: 'webhook_signing_secret', message: 'Webhook signing secret is too long' });
    }
    const table = catalystApp.datastore().table('dealer_integrations');
    let integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    // A refresh token can select a different Zoho organization in the same
    // datacenter. Existing external IDs must never silently follow it. Secret
    // rotation remains allowed; an identity change needs a reviewed migration.
    if (integration && (integration.crm_type === 'ZOHO_CRM' || isZohoCrm)) {
      let identityChanged = body.crm_type !== integration.crm_type ||
        body.base_url !== integration.base_url || body.oauth_accounts_domain !== integration.oauth_accounts_domain;
      for (const [bodyKey, type] of [['oauth_client_id', 'OAUTH2_CLIENT_ID'], ['oauth_refresh_token', 'OAUTH2_REFRESH_TOKEN']]) {
        if (body[bodyKey] && body[bodyKey] !== await integrationAuthService.getDecryptedCredential(catalystApp, integration.ROWID, type)) {
          identityChanged = true;
        }
      }
      if (identityChanged) {
        if (await integrationRepository.hasLinkedLeads(catalystApp, integration.ROWID)) {
          return res.status(409).json({
            error: 'CRM_ACCOUNT_MIGRATION_REQUIRED',
            message: 'This integration has linked leads. Verify the Zoho organization and migrate its lead mappings before changing the CRM account or refresh token.',
          });
        }
      }
    }
    if (integration) zohoCrmOAuthHelper.invalidateToken(integration.ROWID);
    const fields = {
      dealer_code: dealerCode,
      integration_type: body.integration_type,
      crm_type: body.crm_type || 'GENERIC_REST',
      crm_name: body.crm_name || null,
      base_url: body.base_url || null,
      // Zoho and Fusion SD both authenticate via their own crm_type-specific
      // OAuth flow (see genericRestAdapter.js / fusionSdAdapter.js), not the
      // generic single-credential auth_type system every other CRM uses.
      auth_type: (isZohoCrm || isFusionSd || isAutoPlay || isIndiqator) ? null : isDealerStudio ? 'BEARER_TOKEN' : (isStarAuto || isDigitalDealer) ? 'API_KEY' : (body.auth_type || null), // Dealer Studio: Bearer API key; AutoPlay, Indiqator: OAuth client credentials
      create_lead_endpoint: body.create_lead_endpoint || ((isDealerStudio || isAutoPlay) ? '/api/v1/leads' : isIndiqator ? indiqatorAdapter.DEFAULT_CREATE_PATH : isStarAuto ? starAutoAdapter.DEFAULT_CREATE_PATH : isDigitalDealer ? digitalDealerAdapter.DEFAULT_CREATE_PATH : null),
      update_lead_endpoint: isStarAuto ? starAutoAdapter.DEFAULT_UPDATE_PATH : isDigitalDealer ? digitalDealerAdapter.DEFAULT_UPDATE_PATH : (body.update_lead_endpoint || null), // Star Auto, Digital Dealer: reference only, the adapter builds it
      http_method: body.http_method || 'POST',
      update_http_method: body.update_http_method || 'PUT',
      oauth_accounts_domain: isZohoCrm ? (body.oauth_accounts_domain || null) : null,
      webhook_enabled: Boolean(body.webhook_enabled),
      webhook_id_field: body.webhook_id_field || 'id',
      outbound_enabled: true,
      // Fusion SD cannot be read back (no getLead), so nothing is reconciled or
      // replayed for it, but it can PUSH status updates to our webhook. Inbound
      // is therefore on for it only when the "send updates back" toggle is on.
      inbound_enabled: deriveInboundEnabled(body.crm_type, body.webhook_enabled),
      status: (integration?.status === 'ACTIVE' || integration?.status === 'CONNECTED') ? 'CONFIGURING' : 'NOT_CONFIGURED',
    };
    // Dealer Studio only. Needs a `dealership_slug` text column on dealer_integrations
    // (Catalyst Console); written for no other CRM so their saves are unaffected.
    if (isDealerStudio) {
      const slug = typeof body.dealership_slug === 'string' ? body.dealership_slug.trim() : '';
      if (slug && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(slug)) {
        return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field: 'dealership_slug', message: 'Dealership slug may only contain letters, numbers, hyphens and underscores.' });
      }
      fields.dealership_slug = slug || null;

      // Dealer Studio location id: several MG dealers can share one dealership
      // slug, each with its own location. Needs a `dealership_location_id` text
      // column on dealer_integrations (Catalyst Console). Only written when a value
      // is supplied, or when the column already exists on this dealer's row (so it
      // can be cleared) -- a save without it never touches a missing column.
      const rawLocationId = body.dealership_location_id;
      const locationId = rawLocationId === undefined || rawLocationId === null ? '' : String(rawLocationId).trim();
      if (locationId && !/^\d{1,15}$/.test(locationId)) {
        return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field: 'dealership_location_id', message: 'Dealership location ID must be a number (the numeric id Dealer Studio gives for the location).' });
      }
      if (locationId || (integration && 'dealership_location_id' in integration)) {
        fields.dealership_location_id = locationId || null;
      }
    }
    // AutoPlay only: the dealer's AutoPlay account ids (dealer, yard, source and
    // Test Drive campaign), sent with every lead. Need the autoplay_* text columns
    // on dealer_integrations (Catalyst Console). A field is written when a value is
    // supplied, or when its column already exists on this dealer's row (so it can be
    // cleared): a save without one never touches a missing column.
    if (isAutoPlay) {
      const labels = {
        autoplay_dealer_id: 'AutoPlay dealer ID',
        autoplay_yard_id: 'AutoPlay yard ID',
        autoplay_source_id: 'AutoPlay source ID',
        autoplay_campaign_id: 'AutoPlay Test Drive campaign ID',
      };
      for (const [field, label] of Object.entries(labels)) {
        const raw = body[field];
        const value = raw === undefined || raw === null ? '' : String(raw).trim();
        if (value && !/^\d{1,10}$/.test(value)) {
          return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field, message: `${label} must be a number.` });
        }
        if (value || (integration && field in integration)) fields[field] = value || null;
      }
    }
    // Indiqator only: the dealer's Indiqator Department ID (a UUID Indiqator gives
    // per dealer), which decides where every lead is created. Needs an
    // indiqator_department_id text column on dealer_integrations (Catalyst
    // Console); written only when supplied or when the column already exists.
    if (isIndiqator) {
      const raw = body.indiqator_department_id;
      const value = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
      if (value && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) {
        return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION', field: 'indiqator_department_id', message: 'Indiqator department ID must be a UUID (e.g. 06ec3388-4d3a-482d-9239-c1c138e959ab).' });
      }
      if (value || (integration && 'indiqator_department_id' in integration)) fields.indiqator_department_id = value || null;
    }
    if (integration) {
      await table.updateRow({ ROWID: integration.ROWID, ...fields });
    } else {
      integration = await table.insertRow(fields);
    }
    if (isZohoCrm) {
      const credentialWrites = [
        ['oauth_client_id', 'OAUTH2_CLIENT_ID'],
        ['oauth_client_secret', 'OAUTH2_CLIENT_SECRET'],
        ['oauth_refresh_token', 'OAUTH2_REFRESH_TOKEN'],
      ];
      await Promise.all(
        credentialWrites
          .filter(([bodyKey]) => body[bodyKey])
          .map(([bodyKey, credType]) =>
            integrationAuthService.saveCredential(catalystApp, integration.ROWID, credType, body[bodyKey])
          )
      );
    } else if (isFusionSd) {
      const credentialWrites = [
        ['fusion_access_key', 'FUSION_ACCESS_KEY'],
        ['fusion_secret_key', 'FUSION_SECRET_KEY'],
      ];
      await Promise.all(
        credentialWrites
          .filter(([bodyKey]) => body[bodyKey])
          .map(([bodyKey, credType]) =>
            integrationAuthService.saveCredential(catalystApp, integration.ROWID, credType, body[bodyKey])
          )
      );
      // The secret Fusion signs this dealer's webhooks with (Batch 5). Blank
      // leaves the stored one alone, like the keys above.
      const signingSecret = String(body.fusion_webhook_signing_secret || '').trim();
      if (signingSecret) {
        await integrationAuthService.saveCredential(catalystApp, integration.ROWID, 'WEBHOOK_SIGNING_SECRET', signingSecret);
      }
    } else if (isAutoPlay) {
      // Blank leaves the stored value alone, like the other CRMs' keys.
      await Promise.all(
        [['autoplay_client_id', 'AUTOPLAY_CLIENT_ID'], ['autoplay_client_secret', 'AUTOPLAY_CLIENT_SECRET']]
          .filter(([bodyKey]) => String(body[bodyKey] || '').trim())
          .map(([bodyKey, credType]) =>
            integrationAuthService.saveCredential(catalystApp, integration.ROWID, credType, String(body[bodyKey]).trim())
          )
      );
    } else if (isIndiqator) {
      // Blank leaves the stored value alone, like the other CRMs' keys.
      await Promise.all(
        [['indiqator_client_id', 'INDIQATOR_CLIENT_ID'], ['indiqator_client_secret', 'INDIQATOR_CLIENT_SECRET']]
          .filter(([bodyKey]) => String(body[bodyKey] || '').trim())
          .map(([bodyKey, credType]) =>
            integrationAuthService.saveCredential(catalystApp, integration.ROWID, credType, String(body[bodyKey]).trim())
          )
      );
    } else if (body.credential && fields.auth_type) {
      const credType = integrationAuthService.AUTH_TYPE_TO_CREDENTIAL_TYPE[fields.auth_type];
      if (credType) {
        await integrationAuthService.saveCredential(catalystApp, integration.ROWID, credType, body.credential);
      }
    }
    // The secret Dealer Studio signs its Cluster Webhook with (X-Signature). Blank
    // leaves the stored one alone.
    if (isDealerStudio) {
      const signingSecret = String(body.webhook_signing_secret || '').trim();
      if (signingSecret) {
        await integrationAuthService.saveCredential(catalystApp, integration.ROWID, 'WEBHOOK_SIGNING_SECRET', signingSecret);
      }
    }
    // A Fusion token cached for this integration may belong to the old keys
    // or URL. (No-op for other CRM types.)
    fusionSdOAuthHelper.invalidateToken(integration.ROWID);
    zohoCrmOAuthHelper.invalidateToken(integration.ROWID);
    autoPlayAdapter.invalidateToken(integration.ROWID);
    indiqatorAdapter.invalidateToken(integration.ROWID);
    res.json({ integration: safeConfig({ ...integration, ...fields }) });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `PUT integration failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.post('/:dealerCode/integration/test', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  try {
    const dealer = await crmIntegrationService.findDealerByCode(catalystApp, dealerCode);
    if (!dealer) return res.status(404).json({ error: 'DEALER_NOT_FOUND' });
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration || integration.integration_type !== 'EXTERNAL_CRM') {
      return res.status(400).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    }
    const result = await crmIntegrationService.testConnection(catalystApp, integration);
    if (!result.ok) {
      return res.status(502).json({ error: 'EXTERNAL_CRM_ERROR', httpStatus: result.httpStatus });
    }
    res.json(result);
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `Test connection failed for ${dealerCode}`, err);
    let status = 500;
    if (err.code === 'INVALID_CRM_CONFIGURATION') status = 400;
    if (err.code === 'DEALER_HOST_UNREACHABLE') status = 502;
    res.status(status).json({ error: err.code || 'INTERNAL_ERROR' });
  }
});

router.get('/:dealerCode/integration/mappings', requireAdminOrViewRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const [fieldMappings, statusMappingsRaw] = await Promise.all([
      crmIntegrationService.getFieldMappings(catalystApp, integration.ROWID),
      crmIntegrationService.getStatusMappings(catalystApp, integration.ROWID),
    ]);
    const reverseRows = statusMappingsRaw.filter(isReverseStatusRow);
    const usedReverseIds = new Set();
    const seenPairs = new Set();
    const statusMappings = [];

    // Return one UI row per logical pair. Older saves could leave duplicate
    // forward/reverse rows behind; collapsing identical pairs here lets the
    // next successful Save reconcile them without presenting phantom rows.
    statusMappingsRaw.filter(isForwardStatusRow).forEach((forwardRow) => {
      const pairKey = [forwardRow.source_status, forwardRow.target_status]
        .map(pathPolicy.normalizeStatus)
        .join('\u0000');
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);

      const reverseRow = reverseRows.find((candidate) =>
        !usedReverseIds.has(String(candidate.ROWID)) &&
        sameStatus(candidate.source_status, forwardRow.target_status) &&
        sameStatus(candidate.target_status, forwardRow.source_status)
      );
      if (reverseRow) usedReverseIds.add(String(reverseRow.ROWID));

      statusMappings.push({
        ...forwardRow,
        reverse_ROWID: reverseRow?.ROWID,
        // No dealer -> MG partner: an OUTBOUND-ONLY mapping (e.g. MG
        // "Contacted" sent to Fusion as "Open", while Fusion "Open" maps
        // back to "Not Contacted" only).
        ...(reverseRow ? {} : { outbound_only: true }),
      });
    });

    // A dealer -> MG row with no MG -> dealer partner is an INBOUND-ONLY mapping
    // (e.g. Fusion "Won" -> MG "Contacted" without ever sending MG "Contacted"
    // out as "Won"). Shown as its own row in the MG -> dealer orientation the
    // editor uses, flagged inbound_only. Leftover duplicates of a two-way pair
    // are not inbound-only rows and stay in the cleanup count.
    const forwardPairCount = statusMappings.length;
    const outboundOnlyCount = statusMappings.filter((mapping) => mapping.outbound_only).length;
    const inboundOnlyKeys = new Set();
    reverseRows.forEach((reverseRow) => {
      if (usedReverseIds.has(String(reverseRow.ROWID))) return;
      const mgFirstKey = [reverseRow.target_status, reverseRow.source_status]
        .map(pathPolicy.normalizeStatus)
        .join(' ');
      if (seenPairs.has(mgFirstKey) || inboundOnlyKeys.has(mgFirstKey)) return;
      inboundOnlyKeys.add(mgFirstKey);
      statusMappings.push({
        source_status: reverseRow.target_status,
        target_status: reverseRow.source_status,
        inbound_only: true,
        reverse_ROWID: reverseRow.ROWID,
      });
    });
    const inboundOnlyCount = statusMappings.length - forwardPairCount;

    res.json({
      fieldMappings,
      statusMappings,
      statusMappingCleanupRequired:
        statusMappingsRaw.length !== forwardPairCount * 2 - outboundOnlyCount + inboundOnlyCount,
    });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `GET mappings failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.put('/:dealerCode/integration/mappings', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const { fieldMappings = [], statusMappings = [] } = req.body || {};
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const validFieldMappings = fieldMappings
      .filter((m) => m.source_field && m.target_field)
      .map((mapping) => ({
        ...mapping,
        source_field: String(mapping.source_field).trim(),
        target_field: String(mapping.target_field).trim(),
      }));
    if (validFieldMappings.length === 0) {
      return res.status(400).json({ error: 'FIELD_MAPPING_INVALID' });
    }
    const seenFieldSources = new Set();
    const seenFieldTargets = new Set();
    for (const mapping of validFieldMappings) {
      const source = String(mapping.source_field).trim();
      const target = String(mapping.target_field).trim();
      const normalizedTarget = target.toLowerCase();
      if (seenFieldSources.has(source) || seenFieldTargets.has(normalizedTarget)) {
        return res.status(400).json({
          error: 'FIELD_MAPPING_AMBIGUOUS',
          sourceField: source,
          targetField: target,
        });
      }
      seenFieldSources.add(source);
      seenFieldTargets.add(normalizedTarget);
    }
    // Fusion SD expands dotted targets into a nested body
    // (fusionSdAdapter.nestDottedKeys); other CRM types send them as flat keys.
    const targetProblem = findTargetFieldProblem(
      validFieldMappings.map((mapping) => mapping.target_field),
      { nested: ['FUSION_SD', 'DEALER_STUDIO', 'AUTOPLAY', 'INDIQATOR'].includes(integration.crm_type) }
    );
    if (targetProblem) {
      return res.status(400).json({ error: 'FIELD_MAPPING_INVALID', ...targetProblem });
    }
    const configuredSourceFields = new Set(validFieldMappings.map((mapping) => mapping.source_field));
    const missingRequiredFields = missingDeliveryMappingFields([...configuredSourceFields], integration.crm_type);
    if (missingRequiredFields.length > 0) {
      return res.status(400).json({
        error: 'FIELD_MAPPING_INVALID',
        missingFields: missingRequiredFields,
      });
    }
    const validStatusMappings = [];
    const seenStatusPairs = new Set();
    const outboundTargetsBySource = new Map();
    const inboundTargetsBySource = new Map();
    const mgStatusValues = pathPolicy.getMgLeadStatusSet();
    for (const mapping of statusMappings) {
      const sourceStatus = String(mapping.source_status || '').trim();
      const targetStatus = String(mapping.target_status || '').trim();
      if (!sourceStatus || !targetStatus) continue;

      const normalizedSource = pathPolicy.normalizeStatus(sourceStatus);
      const normalizedTarget = pathPolicy.normalizeStatus(targetStatus);
      if (!mgStatusValues.has(normalizedSource)) {
        return res.status(400).json({
          error: 'STATUS_MAPPING_INVALID_SOURCE',
          value: sourceStatus,
        });
      }
      if (pathPolicy.isOemOnlyStatus(sourceStatus)) {
        return res.status(400).json({
          error: 'STATUS_MAPPING_OEM_ONLY',
          value: sourceStatus,
        });
      }

      const inboundOnly = mapping.inbound_only === true;
      const outboundOnly = mapping.outbound_only === true;
      if (inboundOnly && outboundOnly) {
        return res.status(400).json({
          error: 'STATUS_MAPPING_INVALID',
          value: sourceStatus,
        });
      }
      // An inbound-only row never sends anything out, so it cannot make the
      // MG -> dealer direction ambiguous.
      if (!inboundOnly) {
        const priorTarget = outboundTargetsBySource.get(normalizedSource);
        if (priorTarget && priorTarget !== normalizedTarget) {
          return res.status(400).json({
            error: 'STATUS_MAPPING_AMBIGUOUS',
            value: sourceStatus,
          });
        }
        outboundTargetsBySource.set(normalizedSource, normalizedTarget);
      }

      // An outbound-only row never maps a dealer status back, so several MG
      // statuses may go out as the same dealer status (Fusion "Open").
      if (!outboundOnly) {
        const priorInboundTarget = inboundTargetsBySource.get(normalizedTarget);
        if (priorInboundTarget && priorInboundTarget !== normalizedSource) {
          return res.status(400).json({
            error: 'STATUS_MAPPING_AMBIGUOUS',
            value: targetStatus,
          });
        }
        inboundTargetsBySource.set(normalizedTarget, normalizedSource);
      }

      const pairKey = `${normalizedSource}\u0000${normalizedTarget}`;
      if (seenStatusPairs.has(pairKey)) continue;
      seenStatusPairs.add(pairKey);
      validStatusMappings.push({
        ...mapping,
        source_status: sourceStatus,
        target_status: targetStatus,
        inbound_only: inboundOnly,
        outbound_only: outboundOnly,
      });
    }
    // AutoPlay and Indiqator own lead progress and send no status back yet (return
    // updates come later), so they may have no status rows.
    if (validStatusMappings.length === 0 && !['AUTOPLAY', 'INDIQATOR'].includes(integration.crm_type)) {
      return res.status(400).json({ error: 'STATUS_MAPPING_INVALID' });
    }
    const fieldTable = catalystApp.datastore().table('integration_field_mappings');
    const existingFieldRows = await crmIntegrationService.getFieldMappings(catalystApp, integration.ROWID);
    const incomingRowIds = new Set(validFieldMappings.filter((m) => m.ROWID).map((m) => String(m.ROWID)));
    const rowsToDelete = existingFieldRows.filter((r) => !incomingRowIds.has(String(r.ROWID)));
    const rowsToInsert = validFieldMappings.filter((m) => !m.ROWID);
    const existingById = new Map(existingFieldRows.map((r) => [String(r.ROWID), r]));
    const foreignRowId = validFieldMappings.find(
      (mapping) => mapping.ROWID && !existingById.has(String(mapping.ROWID))
    );
    if (foreignRowId) {
      return res.status(400).json({ error: 'FIELD_MAPPING_INVALID' });
    }
    const rowsToUpdate = validFieldMappings.filter((m) => {
      if (!m.ROWID) return false;
      const existing = existingById.get(String(m.ROWID));
      if (!existing) return false;
      return (
        existing.source_field !== m.source_field ||
        existing.target_field !== m.target_field ||
        existing.data_type !== (m.data_type || 'string') ||
        Boolean(existing.required) !== Boolean(m.required)
      );
    });
    // Write the complete desired set before deleting stale rows. Catalyst's
    // datastore API offers no transaction here; delete-first could leave a
    // working dealer with no mappings if a later insert failed mid-save.
    for (const m of rowsToInsert) {
      try {
        await fieldTable.insertRow({
          integration_id: integration.ROWID,
          source_field: m.source_field,
          target_field: m.target_field,
          data_type: m.data_type || 'string',
          required: Boolean(m.required),
        });
      } catch (rowErr) {
        logger.error('dealerCrmIntegrationRoutes', `Field mapping insert failed for ${dealerCode}: ${JSON.stringify(m)}`, rowErr);
        throw rowErr;
      }
    }
    for (const m of rowsToUpdate) {
      await fieldTable.updateRow({
        ROWID: m.ROWID,
        source_field: m.source_field,
        target_field: m.target_field,
        data_type: m.data_type || 'string',
        required: Boolean(m.required),
      });
    }
    for (const r of rowsToDelete) {
      await fieldTable.deleteRow(r.ROWID);
    }
    const statusTable = catalystApp.datastore().table('integration_status_mappings');
    const existingStatusRows = await crmIntegrationService.getStatusMappings(catalystApp, integration.ROWID);
    const existingStatusById = new Map(existingStatusRows.map((row) => [String(row.ROWID), row]));
    const claimedExistingIds = new Set();
    const retainedExistingIds = new Set();

    const findUnclaimedRow = (predicate) => existingStatusRows.find((row) =>
      !claimedExistingIds.has(String(row.ROWID)) && predicate(row)
    );

    // Upsert every complete pair before deleting stale rows. If an insert
    // fails, the old configuration is still present; a later successful
    // save removes duplicates/orphans. This is safer than delete-all-first
    // in a datastore API that does not provide a transaction here.
    for (const mapping of validStatusMappings) {
      let forwardRow = null;
      if (!mapping.inbound_only) {
        forwardRow = mapping.ROWID
          ? existingStatusById.get(String(mapping.ROWID))
          : null;
        if (!forwardRow || !isForwardStatusRow(forwardRow) || claimedExistingIds.has(String(forwardRow.ROWID))) {
          forwardRow = findUnclaimedRow((row) =>
            isForwardStatusRow(row) &&
            sameStatus(row.source_status, mapping.source_status) &&
            sameStatus(row.target_status, mapping.target_status)
          );
        }
      }

      // Inbound-only: no MG -> dealer row is written, and any existing one for
      // this pair is left unclaimed so the stale-row sweep below removes it.
      if (mapping.inbound_only) {
        // fall through to the reverse (dealer -> MG) row only
      } else if (forwardRow) {
        await statusTable.updateRow({
          ROWID: forwardRow.ROWID,
          source_status: mapping.source_status,
          target_status: mapping.target_status,
          direction: 'ZOHO_TO_EXTERNAL',
        });
        claimedExistingIds.add(String(forwardRow.ROWID));
        retainedExistingIds.add(String(forwardRow.ROWID));
      } else {
        await statusTable.insertRow({
          integration_id: integration.ROWID,
          source_status: mapping.source_status,
          target_status: mapping.target_status,
          direction: 'ZOHO_TO_EXTERNAL',
        });
      }

      // Outbound-only: no dealer -> MG row is written, and any existing one for
      // this pair is left unclaimed so the stale-row sweep below removes it.
      if (mapping.outbound_only) continue;

      let reverseRow = mapping.reverse_ROWID
        ? existingStatusById.get(String(mapping.reverse_ROWID))
        : null;
      if (!reverseRow || !isReverseStatusRow(reverseRow) || claimedExistingIds.has(String(reverseRow.ROWID))) {
        reverseRow = findUnclaimedRow((row) =>
          isReverseStatusRow(row) &&
          sameStatus(row.source_status, mapping.target_status) &&
          sameStatus(row.target_status, mapping.source_status)
        );
      }

      if (reverseRow) {
        await statusTable.updateRow({
          ROWID: reverseRow.ROWID,
          source_status: mapping.target_status,
          target_status: mapping.source_status,
          direction: 'EXTERNAL_TO_ZOHO',
        });
        claimedExistingIds.add(String(reverseRow.ROWID));
        retainedExistingIds.add(String(reverseRow.ROWID));
      } else {
        await statusTable.insertRow({
          integration_id: integration.ROWID,
          source_status: mapping.target_status,
          target_status: mapping.source_status,
          direction: 'EXTERNAL_TO_ZOHO',
        });
      }
    }

    for (const staleRow of existingStatusRows) {
      if (!retainedExistingIds.has(String(staleRow.ROWID))) {
        await statusTable.deleteRow(staleRow.ROWID);
      }
    }

    res.json({ ok: true, statusMappingPairs: validStatusMappings.length });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `PUT mappings failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.get('/:dealerCode/integration/logs', requireAdminOrViewRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  try {
    res.json({ logs: await integrationLogService.recentLogsForDealer(catalystApp, dealerCode, limit) });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `GET logs failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.post('/:dealerCode/integration/sync', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const { crmRecordId } = req.body || {};
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    if (integration.status === 'DISABLED') return res.status(400).json({ error: 'INTEGRATION_DISABLED' });
    if (!crmRecordId) return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION' });
    const leadRow = await integrationRepository.findDealerLead(catalystApp, dealerCode, crmRecordId);
    if (!leadRow) {
      return res.status(404).json({ error: 'LEAD_MAPPING_NOT_FOUND' });
    }
    const result = await crmIntegrationService.syncLeadToExternalCrm(catalystApp, integration, leadRow);
    res.json({ ok: true, result });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `Retry sync failed for ${dealerCode}`, err);
    res.status(500).json({ error: err.code || 'INTERNAL_ERROR' });
  }
});

// C1: an admin links a lead the dealer accepted without returning an id
// (ACK_UNRESOLVED) to the dealer's lead id, looked up in the dealer's CRM.
router.post('/:dealerCode/integration/link-lead', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const { crmRecordId, externalLeadId } = req.body || {};
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const leadId = String(externalLeadId || '').trim();
    if (!crmRecordId || !isValidLeadId(leadId)) return res.status(400).json({ error: 'INVALID_EXTERNAL_LEAD_ID' });
    const leadRow = await integrationRepository.findDealerLead(catalystApp, dealerCode, crmRecordId);
    if (!leadRow) return res.status(404).json({ error: 'LEAD_MAPPING_NOT_FOUND' });
    const result = await crmIntegrationService.linkUnresolvedLead(catalystApp, integration, leadRow, leadId);
    res.json({ ok: true, result });
  } catch (err) {
    if (err.code === 'LEAD_NOT_UNRESOLVED') return res.status(409).json({ error: err.code });
    logger.error('dealerCrmIntegrationRoutes', `Linking a lead failed for ${dealerCode}`, err);
    res.status(500).json({ error: err.code || 'INTERNAL_ERROR' });
  }
});

// An admin replays a lead whose automatic retries stopped (RETRY_EXHAUSTED).
router.post('/:dealerCode/integration/replay', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  const { crmRecordId } = req.body || {};
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    if (integration.status === 'DISABLED') return res.status(400).json({ error: 'INTEGRATION_DISABLED' });
    if (!crmRecordId) return res.status(400).json({ error: 'INVALID_CRM_CONFIGURATION' });
    const leadRow = await integrationRepository.findDealerLead(catalystApp, dealerCode, crmRecordId);
    if (!leadRow) return res.status(404).json({ error: 'LEAD_MAPPING_NOT_FOUND' });
    const result = await crmIntegrationService.replayStoppedLead(catalystApp, integration, leadRow);
    res.json({ ok: true, result });
  } catch (err) {
    if (err.code === 'LEAD_NOT_REPLAYABLE') return res.status(409).json({ error: err.code });
    logger.error('dealerCrmIntegrationRoutes', `Replay failed for ${dealerCode}`, err);
    res.status(500).json({ error: err.code || 'INTERNAL_ERROR' });
  }
});

// Connection details for the Dealer CRM page's info popup: dealer, CRM, webhook
// URL, auth header and that CRM type's shared webhook secret (admin only).
router.get('/:dealerCode/integration/webhook-info', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const dealer = await crmIntegrationService.findDealerByCode(catalystApp, dealerCode);
    const info = describeWebhook(integration, dealer);
    logger.info('dealerCrmIntegrationRoutes', `Webhook connection details viewed for dealer ${dealerCode} (${integration.crm_type}) by user ${res.locals?.currentUser?.user_id || 'unknown'}`);
    res.set('Cache-Control', 'no-store');
    res.json(info);
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `Webhook info failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.post('/:dealerCode/integration/webhook-secret', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { dealerCode } = req.params;
  try {
    const integration = await crmIntegrationService.getIntegrationByDealerCode(catalystApp, dealerCode);
    if (!integration) return res.status(404).json({ error: 'INTEGRATION_NOT_CONFIGURED' });
    const secret = crypto.randomBytes(32).toString('hex');
    await integrationAuthService.saveCredential(catalystApp, integration.ROWID, 'WEBHOOK_SECRET', secret);
    res.json({ webhookSecret: secret });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', `Webhook secret generation failed for ${dealerCode}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.post('/oem-crm/status-picklist/refresh', requireAdminRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  try {
    const result = await oemPicklistService.refreshStatusPicklist(catalystApp, 'Lead_Status');
    res.json({ ok: true, ...result });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', 'Status picklist refresh failed', err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.get('/oem-crm/status-picklist', requireAdminOrViewRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  try {
    const values = await oemPicklistService.getCachedStatusPicklist(catalystApp, 'Lead_Status');
    res.json({ values });
  } catch (err) {
    logger.error('dealerCrmIntegrationRoutes', 'Status picklist read failed', err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

router.get('/leads/:crmRecordId/timeline', requireAdminOrViewRole, async (req, res) => {
  const catalystApp = catalyst.initialize(req);
  const { crmRecordId } = req.params;
  try {
    const timeline = await crmIntegrationService.getLeadActivityTimeline(catalystApp, crmRecordId);
    res.json({ timeline });
  } catch (err) {
    logger.error('leadRoutes', `GET timeline failed for ${crmRecordId}`, err);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

module.exports = router;
module.exports._test = { deriveInboundEnabled };
