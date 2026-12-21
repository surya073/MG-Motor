'use strict';

// DIGITAL_DEALER_WEBHOOK_SECRET: one shared token for Digital Dealer dealers' return updates
// (X-Webhook-Token or HMAC X-Signature), alongside the dealer's own WEBHOOK_SECRET.

const test = require('node:test');
const assert = require('node:assert/strict');

const integrationAuthService = require('../services/integrations/integrationAuthService');
const { verifyWebhook, computeHmac } = require('../services/integrations/webhookVerificationService');

const DD_SECRET = 'a'.repeat(64);
const OWN = 'own-secret-of-the-dealer-0123456789abcdef';
const body = Buffer.from(JSON.stringify({ externalEnquiryId: 'ENQ-1', leadId: '4fcaf731-9989-45dd-95c0-eb3916576228', status: 'Contacted' }));
const integration = (crm_type) => ({ ROWID: '1', dealer_code: '654324', crm_type, webhook_enabled: true });

function setup(t, { own = null, secret = DD_SECRET } = {}) {
  t.mock.method(integrationAuthService, 'getDecryptedCredential', async () => own);
  const saved = process.env.DIGITAL_DEALER_WEBHOOK_SECRET;
  if (secret) process.env.DIGITAL_DEALER_WEBHOOK_SECRET = secret; else delete process.env.DIGITAL_DEALER_WEBHOOK_SECRET;
  t.after(() => {
    if (saved === undefined) delete process.env.DIGITAL_DEALER_WEBHOOK_SECRET; else process.env.DIGITAL_DEALER_WEBHOOK_SECRET = saved;
  });
}
const token = (s) => ({ 'x-webhook-token': s });
const signed = (s) => ({ 'x-signature': computeHmac(s, body) });

test('a Digital Dealer dealer accepts DIGITAL_DEALER_WEBHOOK_SECRET as X-Webhook-Token or as the HMAC key', async (t) => {
  setup(t);
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, token(DD_SECRET))).ok, true);
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, signed(DD_SECRET))).ok, true);
});

test('the dealer\'s own secret keeps working alongside it', async (t) => {
  setup(t, { own: OWN });
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, token(OWN))).ok, true);
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, token(DD_SECRET))).ok, true);
});

test('a wrong token or signature is rejected', async (t) => {
  setup(t);
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, token('nope'))).ok, false);
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, signed('nope'))).ok, false);
  assert.equal((await verifyWebhook({}, integration('DIGITAL_DEALER'), body, {})).ok, false);
});

test('DIGITAL_DEALER_WEBHOOK_SECRET is never accepted for another CRM type', async (t) => {
  setup(t);
  const result = await verifyWebhook({}, integration('GENERIC_REST'), body, token(DD_SECRET));
  assert.equal(result.ok, false);
});

test('with the env var unset and no dealer secret, Digital Dealer webhooks are refused as not configured', async (t) => {
  setup(t, { secret: null });
  const result = await verifyWebhook({}, integration('DIGITAL_DEALER'), body, token(DD_SECRET));
  assert.deepEqual(result, { ok: false, reason: 'WEBHOOK_AUTH_NOT_CONFIGURED' });
});

test('DIGITAL_DEALER_WEBHOOK_SECRET is not accepted for an AutoPlay dealer', async (t) => {
  setup(t);
  const result = await verifyWebhook({}, integration('AUTOPLAY'), body, token(DD_SECRET));
  assert.equal(result.ok, false);
});

test('DIGITAL_DEALER_WEBHOOK_SECRET is not accepted for an Indiqator dealer', async (t) => {
  setup(t);
  const result = await verifyWebhook({}, integration('INDIQATOR'), body, token(DD_SECRET));
  assert.equal(result.ok, false);
});

test('X-API-Key carrying DIGITAL_DEALER_WEBHOOK_SECRET is accepted', async (t) => {
  setup(t);
  const result = await verifyWebhook({}, integration('DIGITAL_DEALER'), body, { 'x-api-key': DD_SECRET });
  assert.equal(result.ok, true);
});
