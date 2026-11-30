/**
 * TASK 19 AUTOMATED VERIFICATION SUITE
 * Tests separate webhook verification tokens, HMAC validation on raw-body,
 * correct Meta API versions (Graph v27.0, Marketing v26.0), safe preflight audit,
 * and zero secret leakage.
 */

const crypto = require('crypto');
const assert = require('assert');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '.env') });
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://test_user:test_pass@localhost:5432/test_lms_db';
}
if (!process.env.ENCRYPTION_KEY) {
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
}

let totalTests = 0;
let passedTests = 0;

async function test(name, fn) {
  totalTests++;
  try {
    await fn();
    console.log(`✅ [PASS] Scenario ${totalTests}: ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`❌ [FAIL] Scenario ${totalTests}: ${name}`);
    console.error(`   Error: ${err.message}\n`);
  }
}

async function runTask19Tests() {
  console.log('================================================================');
  console.log('🧪 RUNNING TASK 19 META API VERSION & WEBHOOK VERIFICATION SUITE');
  console.log('================================================================\n');

  // ── 1. Separate Webhook Verification Tokens ──────────────────────────────────
  const whatsappToken = 'wa_sec_token_' + crypto.randomBytes(16).toString('hex');
  const metaToken = 'meta_sec_token_' + crypto.randomBytes(16).toString('hex');
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = whatsappToken;
  process.env.META_WEBHOOK_VERIFY_TOKEN = metaToken;

  const { verifyWebhook: verifyWhatsApp } = require('./dist/controllers/whatsAppWebhook.controller');
  const { verifyMetaWebhook } = require('./dist/controllers/metaSocial.controller');

  await test('WhatsApp GET Verification strictly requires WHATSAPP_WEBHOOK_VERIFY_TOKEN', async () => {
    let status = 0;
    let responseBody = '';
    const mockRes = {
      status(s) { status = s; return this; },
      send(b) { responseBody = b; return this; },
      json(b) { responseBody = b; return this; },
    };

    // Valid WhatsApp token
    verifyWhatsApp(
      { query: { 'hub.mode': 'subscribe', 'hub.verify_token': whatsappToken, 'hub.challenge': 'CHALLENGE_WA' } },
      mockRes
    );
    assert.strictEqual(status, 200);
    assert.strictEqual(responseBody, 'CHALLENGE_WA');

    // Cross-token attempt (using Meta token for WhatsApp) must FAIL with 403
    status = 0;
    verifyWhatsApp(
      { query: { 'hub.mode': 'subscribe', 'hub.verify_token': metaToken, 'hub.challenge': 'CHALLENGE_WA' } },
      mockRes
    );
    assert.strictEqual(status, 403, 'Cross-token attempt must be rejected with 403');
  });

  await test('Meta Page GET Verification strictly requires META_WEBHOOK_VERIFY_TOKEN', async () => {
    let status = 0;
    let responseBody = '';
    const mockRes = {
      status(s) { status = s; return this; },
      send(b) { responseBody = b; return this; },
      json(b) { responseBody = b; return this; },
      sendStatus(s) { status = s; return this; },
    };

    // Valid Meta token
    verifyMetaWebhook(
      { query: { 'hub.mode': 'subscribe', 'hub.verify_token': metaToken, 'hub.challenge': 'CHALLENGE_META' } },
      mockRes
    );
    assert.strictEqual(status, 200);
    assert.strictEqual(responseBody, 'CHALLENGE_META');

    // Cross-token attempt (using WhatsApp token for Meta) must FAIL with 403
    status = 0;
    verifyMetaWebhook(
      { query: { 'hub.mode': 'subscribe', 'hub.verify_token': whatsappToken, 'hub.challenge': 'CHALLENGE_META' } },
      mockRes
    );
    assert.strictEqual(status, 403, 'Cross-token attempt must be rejected with 403');
  });

  // ── 2. Invalid Verification Token Rejection ──────────────────────────────────
  await test('Invalid verification tokens or missing mode return 403 Forbidden', async () => {
    let status = 0;
    const mockRes = {
      status(s) { status = s; return this; },
      send() { return this; },
      json() { return this; },
      sendStatus(s) { status = s; return this; },
    };

    verifyMetaWebhook(
      { query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong_attacker_token', 'hub.challenge': '123' } },
      mockRes
    );
    assert.strictEqual(status, 403);

    verifyWhatsApp(
      { query: { 'hub.mode': 'invalid_mode', 'hub.verify_token': whatsappToken, 'hub.challenge': '123' } },
      mockRes
    );
    assert.strictEqual(status, 403);
  });

  // ── 3. HMAC-SHA256 Verification & Raw Body ────────────────────────────────────
  const { verifyMetaWebhookSignature } = require('./dist/utils/whatsAppCanonical.util');

  await test('Valid and Tampered HMAC-SHA256 Signatures using Raw Buffer', async () => {
    const appSecret = 'super_secret_meta_app_key_xyz987';
    const rawBuffer = Buffer.from('{"entry":[{"id":"100","time":1732958400}]}', 'utf8');
    const hmac = crypto.createHmac('sha256', appSecret).update(rawBuffer).digest('hex');
    const signature = `sha256=${hmac}`;

    // Valid buffer
    assert.strictEqual(verifyMetaWebhookSignature(rawBuffer, signature, appSecret), true);

    // Tampered buffer
    const tampered = Buffer.from('{"entry":[{"id":"999","time":1732958400}]}', 'utf8');
    assert.strictEqual(verifyMetaWebhookSignature(tampered, signature, appSecret), false);

    // Wrong secret
    assert.strictEqual(verifyMetaWebhookSignature(rawBuffer, signature, 'wrong_secret'), false);
  });

  // ── 4. API Versioning Audit (Graph v27.0, Marketing v26.0) ───────────────────
  const {
    META_API_VERSIONS,
    getGraphApiBaseUrl,
    getInstagramApiBaseUrl,
    getMarketingApiBaseUrl,
    getWhatsAppApiBaseUrl,
  } = require('./dist/config/metaApiVersions');

  await test('Meta API Version per Product matches supported versions (Graph v27.0, Marketing v26.0)', async () => {
    assert.strictEqual(META_API_VERSIONS.GRAPH_API, 'v27.0', 'Facebook Graph API must default to v27.0');
    assert.strictEqual(META_API_VERSIONS.INSTAGRAM_GRAPH, 'v27.0', 'Instagram Graph API must default to v27.0');
    assert.strictEqual(META_API_VERSIONS.WHATSAPP_API, 'v27.0', 'WhatsApp Cloud API must default to v27.0');
    assert.strictEqual(META_API_VERSIONS.MARKETING_API, 'v26.0', 'Meta Marketing API must default to v26.0');

    assert.ok(getGraphApiBaseUrl().includes('/v27.0'));
    assert.ok(getInstagramApiBaseUrl().includes('/v27.0'));
    assert.ok(getWhatsAppApiBaseUrl().includes('/v27.0'));
    assert.ok(getMarketingApiBaseUrl().includes('/v26.0'));
  });

  // ── 5. Safe Administrator Connection Preflight Audit ──────────────────────────
  const { getConnectionPreflight } = require('./dist/controllers/metaSocial.controller');

  await test('Safe Preflight Reports Environment and Capabilities without Leaking Secrets', async () => {
    let responseData = null;
    let statusCode = 0;
    const mockRes = {
      status(s) { statusCode = s; return this; },
      json(d) { responseData = d; return this; },
    };

    await getConnectionPreflight({ user: { id: 'admin-1', role: 'admin' } }, mockRes);
    assert.strictEqual(statusCode, 200);
    assert.ok(responseData.success);
    assert.ok(responseData.environmentCheck);
    assert.ok(responseData.capabilities);

    // Verify ZERO secret leakage
    const jsonStr = JSON.stringify(responseData);
    assert.strictEqual(jsonStr.includes(whatsappToken), false, 'WHATSAPP_WEBHOOK_VERIFY_TOKEN must never be leaked');
    assert.strictEqual(jsonStr.includes(metaToken), false, 'META_WEBHOOK_VERIFY_TOKEN must never be leaked');
    if (process.env.META_APP_SECRET) {
      assert.strictEqual(jsonStr.includes(process.env.META_APP_SECRET), false, 'META_APP_SECRET must never be leaked');
    }

    // Verify presence flags are boolean
    assert.strictEqual(typeof responseData.environmentCheck.META_APP_SECRET.present, 'boolean');
    assert.strictEqual(typeof responseData.environmentCheck.WHATSAPP_WEBHOOK_VERIFY_TOKEN.present, 'boolean');
    assert.strictEqual(typeof responseData.environmentCheck.META_WEBHOOK_VERIFY_TOKEN.present, 'boolean');
  });

  // ── Summary Output ────────────────────────────────────────────────────────────
  console.log('\n================================================================');
  console.log(`📊 TEST SUITE SUMMARY: ${passedTests}/${totalTests} TESTS PASSED`);
  console.log('================================================================\n');

  if (passedTests === totalTests) {
    console.log('🌟 ALL TASK 19 VERIFICATION SCENARIOS PASSED WITH ZERO FAILURES!\n');
    process.exit(0);
  } else {
    console.error(`⚠️ ${totalTests - passedTests} TEST(S) FAILED.\n`);
    process.exit(1);
  }
}

runTask19Tests().catch((e) => {
  console.error('Fatal test error:', e);
  process.exit(1);
});
