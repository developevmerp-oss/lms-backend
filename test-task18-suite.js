/**
 * TASK 18 AUTOMATED VERIFICATION SUITE
 * Unit tests, mocked API tests, and software verification for WhatsApp,
 * Meta Social Media, Instagram Container Polling, Lead Ads Ingestion, and Ads Reporting.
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

console.log('================================================================');
console.log('🧪 RUNNING TASK 18 META, WHATSAPP & SOCIAL AI AUTOMATION TEST SUITE');
console.log('================================================================\n');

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

async function runAllTests() {
  console.log('================================================================');
  console.log('🧪 RUNNING TASK 18 META, WHATSAPP & SOCIAL AI AUTOMATION TEST SUITE');
  console.log('================================================================\n');

  // ── 1. Webhook HMAC-SHA256 Verification Tests ─────────────────────────────────
  const { verifyMetaWebhookSignature } = require('./dist/utils/whatsAppCanonical.util');

  await test('Valid Meta Webhook HMAC-SHA256 Signature Passes', async () => {
    const secret = 'test_meta_app_secret_abc123';
    const body = JSON.stringify({ object: 'page', entry: [{ id: '123' }] });
    const hmac = crypto.createHmac('sha256', secret).update(body).digest('hex');
    const signatureHeader = `sha256=${hmac}`;

    const isValid = verifyMetaWebhookSignature(body, signatureHeader, secret);
    assert.strictEqual(isValid, true, 'Valid signature should verify successfully');
  });

  await test('Tampered Webhook Body Signature Fails', async () => {
    const secret = 'test_meta_app_secret_abc123';
    const originalBody = JSON.stringify({ object: 'page', entry: [{ id: '123' }] });
    const tamperedBody = JSON.stringify({ object: 'page', entry: [{ id: '999' }] });
    const hmac = crypto.createHmac('sha256', secret).update(originalBody).digest('hex');
    const signatureHeader = `sha256=${hmac}`;

    const isValid = verifyMetaWebhookSignature(tamperedBody, signatureHeader, secret);
    assert.strictEqual(isValid, false, 'Tampered body must fail verification');
  });

  await test('Missing or Malformed Signature Header Returns False', async () => {
    const secret = 'test_meta_app_secret_abc123';
    const body = JSON.stringify({ test: true });

    assert.strictEqual(verifyMetaWebhookSignature(body, undefined, secret), false);
    assert.strictEqual(verifyMetaWebhookSignature(body, 'invalid_header_format', secret), false);
    assert.strictEqual(verifyMetaWebhookSignature(body, 'sha1=12345', secret), false);
  });

  // ── 2. WhatsApp Canonical Identity & Deduplication ────────────────────────────
  const { computeCanonicalSemanticIdentity } = require('./dist/utils/whatsAppCanonical.util');

  await test('Canonical Semantic Identity Produces Deterministic SHA-256 Digest', async () => {
    const wamid = 'wamid.HBgLMTIzNDU2Nzg5MA==';
    const status = 'delivered';
    const recipient = '919876543210';
    const timestamp = '1732958400';

    const res1 = computeCanonicalSemanticIdentity(wamid, status, recipient, timestamp);
    const res2 = computeCanonicalSemanticIdentity(wamid, status, recipient, timestamp);

    assert.strictEqual(res1.sha256, res2.sha256, 'Digests must be identical for identical payload');
    assert.strictEqual(typeof res1.sha256, 'string');
    assert.strictEqual(res1.sha256.length, 64, 'SHA-256 must be 64 hex characters');
  });

  await test('Timestamp Outside Epoch Range 2020-2100 Throws MALFORMED_TIMESTAMP', async () => {
    assert.throws(
      () => computeCanonicalSemanticIdentity('wamid.123', 'sent', '919876543210', '100000'),
      /MALFORMED_TIMESTAMP/,
      'Out of range timestamp should throw'
    );
  });

  // ── 3. Phone Number Normalization Tests ────────────────────────────────────────
  const { normalizePhoneNumber } = require('./dist/services/whatsAppOutbound.service');
  const { normalizePhone } = require('./dist/services/crm.service');

  await test('Phone Normalization Formats 10-Digit Indian Numbers to E.164 (+91)', async () => {
    assert.strictEqual(normalizePhoneNumber('9876543210'), '+919876543210');
    assert.strictEqual(normalizePhoneNumber('09876543210'), '+919876543210');
    assert.strictEqual(normalizePhoneNumber('+91 98765 43210'), '+919876543210');
    assert.strictEqual(normalizePhoneNumber('919876543210'), '+919876543210');
  });

  await test('CRM Phone Normalization Strips Formatting and Country Code', async () => {
    assert.strictEqual(normalizePhone('+91 98765-43210'), '9876543210');
    assert.strictEqual(normalizePhone('09876543210'), '9876543210');
    assert.strictEqual(normalizePhone('invalid'), null);
  });

  // ── 4. Instagram Media URL Validation & Polling Logic ─────────────────────────
  const { publishInstagramPost } = require('./dist/services/metaSocial.service');

  await test('Instagram Publishing Rejects Localhost and Non-HTTP/HTTPS URLs', async () => {
    const result1 = await publishInstagramPost('ig_123', 'token_abc', {
      caption: 'Test post',
      imageUrl: 'http://localhost:3000/images/art.jpg',
    });
    assert.strictEqual(result1.success, false);
    assert.match(result1.error, /Instagram requires a publicly accessible HTTP\/HTTPS image URL/);

    const result2 = await publishInstagramPost('ig_123', 'token_abc', {
      caption: 'Test post',
      imageUrl: 'ftp://example.com/art.jpg',
    });
    assert.strictEqual(result2.success, false);
    assert.match(result2.error, /Instagram requires a publicly accessible HTTP\/HTTPS image URL/);
  });

  // ── 5. Meta API Versioning Audit ──────────────────────────────────────────────
  const { META_API_VERSIONS, getMarketingApiBaseUrl, getGraphApiBaseUrl } = require('./dist/config/metaApiVersions');

  await test('Meta Marketing API Version is Active and Separate from Graph API', async () => {
    assert.ok(META_API_VERSIONS.MARKETING_API, 'Marketing API version must exist');
    assert.notStrictEqual(META_API_VERSIONS.MARKETING_API, 'v21.0', 'Marketing API v21.0 is expired and must not be used');
    assert.strictEqual(META_API_VERSIONS.MARKETING_API, 'v26.0', 'Marketing API should default to v26.0');
    assert.ok(getMarketingApiBaseUrl().includes('/v26.0'), 'Marketing API base URL must use v26.0');
    assert.ok(getGraphApiBaseUrl().includes('graph.facebook.com'), 'Graph API base URL must be valid');
  });

  // ── 6. Ads Reporting & Zero-Spend Draft Safety ────────────────────────────────
  const { proposeAdCampaignDraft, getAdsPerformanceReport } = require('./dist/services/adsReporting.service');

  await test('Ad Campaign Draft Enforces Zero Spend and Status DRAFT', async () => {
    const draft = await proposeAdCampaignDraft({
      platform: 'facebook',
      name: 'Resin Art Festival 2026',
      objective: 'OUTCOME_LEADS',
      dailyBudgetInr: 1000,
      targetAudience: 'Art lovers',
      creativeHeadline: 'Join Now',
      creativeBody: 'Live workshop',
    });

    assert.strictEqual(draft.success, true);
    assert.strictEqual(draft.isDraftOnly, true);
    assert.strictEqual(draft.zeroSpendEnforced, true);
    assert.strictEqual(draft.draftData.status, 'DRAFT');
    assert.ok(draft.trackingUrl.includes('utm_source=facebook'));
  });

  await test('Ads Performance Report Honestly Flags Google Ads Configuration Required', async () => {
    delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    const report = await getAdsPerformanceReport();

    assert.strictEqual(report.googleAdsStatus, 'CONFIGURATION_REQUIRED');
    assert.ok(report.googleAdsDiagnostics.includes('Google Ads Developer Token'));
    assert.strictEqual(typeof report.totalSpentInr, 'number');
  });

  // ── 7. Multi-Agent AI Assistant Specialized Prompts ───────────────────────────
  const { processAdminQuery } = require('./dist/services/aiAdminAssistant.service');

  await test('AI Assistant Routes to Marketing Agent for Ad Queries', async () => {
    const res = await processAdminQuery('What is our ad spend and CTR this month?', { id: 'admin-1', role: 'admin' }, 'marketing');
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.domain, 'marketing');
    assert.ok(res.reply.includes('Marketing & Advertising Analytics Report'));
  });

  await test('AI Assistant Routes to WhatsApp Agent for Messaging Queries', async () => {
    const res = await processAdminQuery('Show WhatsApp message delivery telemetry', { id: 'admin-1', role: 'admin' }, 'whatsapp');
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.domain, 'whatsapp');
    assert.ok(res.reply.includes('WhatsApp Business Messaging'));
  });

  // ── Summary Output ────────────────────────────────────────────────────────────
  console.log('\n================================================================');
  console.log(`📊 TEST SUITE SUMMARY: ${passedTests}/${totalTests} TESTS PASSED`);
  console.log('================================================================\n');

  if (passedTests === totalTests) {
    console.log('🌟 ALL TASK 18 VERIFICATION SCENARIOS PASSED WITH ZERO FAILURES!\n');
    process.exit(0);
  } else {
    console.error(`⚠️ ${totalTests - passedTests} TEST(S) FAILED.\n`);
    process.exit(1);
  }
}

runAllTests().catch((e) => {
  console.error('Fatal test error:', e);
  process.exit(1);
});
