// Exercise the real site and bot entitlement readers against an isolated,
// disposable PostgreSQL database. This script never calls Stripe or Discord.
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

if (process.env.TEST_DB_DISPOSABLE !== 'yes' || !process.env.TEST_DATABASE_URL) {
  throw Error('Set TEST_DB_DISPOSABLE=yes and TEST_DATABASE_URL to the disposable local database');
}
const testDb = new URL(process.env.TEST_DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(testDb.protocol)
  || testDb.hostname !== '127.0.0.1'
  || testDb.port !== '61853'
  || testDb.pathname !== '/postgres'
  || testDb.username !== 'postgres'
  || testDb.search
  || testDb.hash) {
  throw Error('Only the dedicated Premium expiry test database is allowed');
}
process.env.DATABASE_URL = testDb.href;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'server-only') return {};
  if (request.startsWith('@/')) request = path.join(process.cwd(), 'src', request.slice(2));
  return originalLoad.call(this, request, parent, isMain);
};
require.extensions['.ts'] = function (module, filename) {
  const ts = require('typescript');
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText, filename);
};

const { Pool } = require('pg');
const pool = new Pool({ connectionString: testDb.href, max: 2 });
const { databasePool } = require('../src/lib/database.ts');
const { getDashboardBillingState, hasActivePremium } = require('../src/lib/billing.ts');
const botRoot = path.resolve(process.cwd(), '..', 'event-discord-bot');
const { PrismaClient } = require(path.join(botRoot, 'node_modules', '@prisma', 'client'));
const { BillingService } = require(path.join(botRoot, 'src', 'bot', 'billing', 'service.ts'));
const prisma = new PrismaClient();
const billing = new BillingService(prisma);
const guildId = `codex_expiry_${randomUUID().replaceAll('-', '')}`;
const markerId = 'codex-premium-expiry-20261205';

async function run() {
  const marker = await pool.query(
    'SELECT id FROM "CodexPremiumExpiryDisposableMarker" WHERE id = $1',
    [markerId],
  );
  assert.equal(marker.rowCount, 1, 'the dedicated disposable database marker must exist');

  await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [guildId]);
  const subscription = await pool.query(`
    INSERT INTO "BillingSubscription" (
      "guildId", product, provider, status, "externalSubscriptionId",
      "currentPeriodStart", "currentPeriodEnd", "cancelAtPeriodEnd", metadata, "updatedAt"
    ) VALUES (
      $1, 'BUNDLE', 'STRIPE', 'ACTIVE', $2,
      NOW() AT TIME ZONE 'UTC', (NOW() AT TIME ZONE 'UTC') + INTERVAL '5 minutes', TRUE,
      $3::jsonb, NOW() AT TIME ZONE 'UTC'
    ) RETURNING id, "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd"
  `, [guildId, `sub_${guildId}`, JSON.stringify({ environment: 'sandbox', test: 'premium-expiry' })]);
  const subscriptionId = subscription.rows[0].id;
  await pool.query(`
    INSERT INTO "GuildEntitlement" (
      "guildId", feature, source, "subscriptionId", active, "validUntil", "updatedAt"
    ) SELECT $1, feature::"BillingFeature", 'SUBSCRIPTION', $2, TRUE,
      (NOW() AT TIME ZONE 'UTC') + INTERVAL '5 minutes', NOW() AT TIME ZONE 'UTC'
      FROM unnest(ARRAY['EVENTS', 'KILLBOARD']) AS feature
  `, [guildId, subscriptionId]);

  const beforeNow = new Date();
  const [siteBefore, sitePremiumBefore, botBefore, botFeatureBefore] = await Promise.all([
    getDashboardBillingState(guildId, beforeNow),
    hasActivePremium({ query: pool.query.bind(pool) }, guildId),
    billing.getGuildBillingState(guildId, beforeNow),
    billing.hasFeature(guildId, 'EVENTS', beforeNow),
  ]);
  assert.equal(siteBefore.plan, 'BUNDLE');
  assert.ok(siteBefore.features.includes('EVENTS'));
  assert.ok(siteBefore.features.includes('KILLBOARD'));
  assert.equal(sitePremiumBefore, true);
  assert.equal(botBefore.plan, 'BUNDLE');
  assert.ok(botBefore.features.has('EVENTS'));
  assert.ok(botBefore.features.has('KILLBOARD'));
  assert.equal(botFeatureBefore, true);
  assert.equal(await billing.hasFeature(guildId, 'KILLBOARD', beforeNow), true);
  assert.equal(siteBefore.recurringSubscription, null, 'the cancellation fixture is Stripe, not Asaas');

  // Paid access lasts through the UTC day of expiry, with an exclusive
  // midnight boundary. Provider timestamps remain unchanged.
  const providerEnd = subscription.rows[0].currentPeriodEnd;
  const atExpiry = new Date(Math.ceil(providerEnd.getTime() / 86_400_000) * 86_400_000);
  if (atExpiry > providerEnd) {
    const [siteGrace, botGrace] = await Promise.all([
      getDashboardBillingState(guildId, providerEnd),
      billing.getGuildBillingState(guildId, providerEnd),
    ]);
    assert.equal(siteGrace.plan, 'BUNDLE');
    assert.equal(botGrace.plan, 'BUNDLE');
  }
  const [siteAtExpiry, botAtExpiry] = await Promise.all([
    getDashboardBillingState(guildId, atExpiry),
    billing.getGuildBillingState(guildId, atExpiry),
  ]);
  assert.equal(siteAtExpiry.plan, 'FREE');
  assert.deepEqual(siteAtExpiry.features, []);
  assert.equal(botAtExpiry.plan, 'FREE');
  assert.equal(botAtExpiry.features.size, 0);

  // Simulate the passage past the paid-through timestamp in this disposable DB.
  // Keep ACTIVE + cancelAtPeriodEnd=true to verify access expires by time even
  // before a provider cancellation webhook changes the status.
  await pool.query(`
    UPDATE "BillingSubscription"
    SET "currentPeriodEnd" = (NOW() AT TIME ZONE 'UTC') - INTERVAL '2 days',
        "updatedAt" = NOW() AT TIME ZONE 'UTC'
    WHERE id = $1
  `, [subscriptionId]);

  // A stale entitlement with a future validUntil must not override an expired
  // subscription, even when its active flag remains true.
  const staleNow = new Date();
  const [siteStale, sitePremiumStale, botStale] = await Promise.all([
    getDashboardBillingState(guildId, staleNow),
    hasActivePremium({ query: pool.query.bind(pool) }, guildId),
    billing.getGuildBillingState(guildId, staleNow),
  ]);
  assert.equal(siteStale.plan, 'FREE');
  assert.deepEqual(siteStale.features, []);
  assert.equal(sitePremiumStale, false);
  assert.equal(botStale.plan, 'FREE');
  assert.equal(botStale.features.size, 0);
  await pool.query(`
    UPDATE "GuildEntitlement"
    SET "validUntil" = (NOW() AT TIME ZONE 'UTC') - INTERVAL '2 days',
        "updatedAt" = NOW() AT TIME ZONE 'UTC'
    WHERE "subscriptionId" = $1
  `, [subscriptionId]);

  const afterNow = new Date();
  const [siteAfter, sitePremiumAfter, botAfter, botFeatureAfter, persisted] = await Promise.all([
    getDashboardBillingState(guildId, afterNow),
    hasActivePremium({ query: pool.query.bind(pool) }, guildId),
    billing.getGuildBillingState(guildId, afterNow),
    billing.hasFeature(guildId, 'EVENTS', afterNow),
    pool.query('SELECT status::text, "cancelAtPeriodEnd" FROM "BillingSubscription" WHERE id = $1', [subscriptionId]),
  ]);
  assert.equal(siteAfter.plan, 'FREE');
  assert.deepEqual(siteAfter.features, []);
  assert.equal(sitePremiumAfter, false);
  assert.equal(botAfter.plan, 'FREE');
  assert.equal(botAfter.features.size, 0);
  assert.equal(botFeatureAfter, false);
  assert.equal(await billing.hasFeature(guildId, 'KILLBOARD', afterNow), false);
  assert.equal(persisted.rows[0].status, 'ACTIVE');
  assert.equal(persisted.rows[0].cancelAtPeriodEnd, true);
  console.log('PASS site and bot grant Premium before paid-through date and revoke access after expiry with renewal canceled');
}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await pool.query('DELETE FROM "Guilds" WHERE "guildID" = $1', [guildId]);
      await prisma.$disconnect();
      await databasePool.end();
      await pool.end();
    } catch (error) {
      console.error('Test cleanup failed:', error);
      process.exitCode = 1;
    }
  });
