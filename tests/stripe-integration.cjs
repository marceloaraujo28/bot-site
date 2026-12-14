// Runs only against the disposable PostgreSQL container created for this task.
// No real Stripe SDK requests are permitted.
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const ts = require('typescript');
const { randomUUID } = require('node:crypto');
if (process.env.TEST_DB_DISPOSABLE !== 'yes' || !process.env.TEST_DATABASE_URL) throw Error('Set TEST_DB_DISPOSABLE=yes and TEST_DATABASE_URL to a disposable local database');
const testDb = new URL(process.env.TEST_DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(testDb.protocol) || testDb.hostname !== '127.0.0.1' || testDb.port !== '61852' || testDb.pathname !== '/postgres' || testDb.username !== 'postgres' || testDb.search || testDb.hash) throw Error('Only the dedicated Stripe test container is allowed');
process.env.DATABASE_URL = testDb.href;
process.env.STRIPE_ENVIRONMENT = 'sandbox';
process.env.STRIPE_SECRET_KEY = 'sk_test_local_mock';
globalThis.fetch = async () => { throw Error('external_network_blocked'); };
const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = typeof args[0] === 'object' ? args[0] : { port: args[0], host: args[1] };
  if (!o || o.host !== '127.0.0.1' || Number(o.port) !== Number(testDb.port)) throw Error('external_network_blocked');
  return socketConnect.apply(this, args);
};
const originalLoad = Module._load;
const periods = new Map();
const charges = new Map();
const refundsByCharge = new Map();
const refundRecords = new Map();
const checkoutSessions = new Map();
let subscription;
let subscriptionUpdates = 0;
let cancelDuringUpdate = false;
class FakeStripe {
  constructor() {
    this.checkout = { sessions: { retrieve: async (id) => checkoutSessions.get(id) ?? (() => { throw Error('unknown_mock_checkout'); })() } };
    this.subscriptions = {
      retrieve: async (id) => subscription?.id === id ? subscription : (() => { throw Error('unknown_mock_subscription'); })(),
      update: async (id, params) => {
        if (subscription?.id !== id) throw Error('unknown_mock_subscription');
        subscriptionUpdates += 1;
        if (cancelDuringUpdate) {
          cancelDuringUpdate = false;
          subscription = { ...subscription, status: 'canceled', cancel_at_period_end: false };
          throw Error('invalid_canceled_subscription_fields');
        }
        subscription = { ...subscription, cancel_at_period_end: params.cancel_at_period_end };
        return subscription;
      },
    };
    this.invoices = { listLineItems: async (id) => ({ has_more: false, data: [{ subscription: subscription.id, period: periods.get(id) }] }) };
    this.invoicePayments = { list: async ({ invoice }) => ({ has_more: false, data: [{ payment: { payment_intent: `pi_${invoice}` } }] }) };
    this.paymentIntents = { retrieve: async (id) => ({ id, livemode: false, status: 'succeeded' }) };
    this.charges = {
      list: async ({ payment_intent }) => ({ has_more: false, data: [charges.get(payment_intent) ?? { id: `ch_${payment_intent}`, payment_intent, livemode: false, refunded: false, amount_refunded: 0 }] }),
      retrieve: async (id) => [...charges.values()].find(charge => charge.id === id) ?? (() => { throw Error('unknown_mock_charge'); })(),
    };
    this.refunds = {
      list: async ({ charge }) => ({ has_more: false, data: refundsByCharge.get(charge) ?? [] }),
      retrieve: async (id) => refundRecords.get(id) ?? (() => { throw Error('unknown_mock_refund'); })(),
    };
    this.disputes = { list: async () => ({ has_more: false, data: [] }) };
  }
}
Module._load = function (request, parent, isMain) {
  if (request === 'server-only') return {};
  if (request === 'stripe') return FakeStripe;
  if (request.startsWith('@/')) request = path.join(process.cwd(), 'src', request.slice(2));
  return originalLoad.call(this, request, parent, isMain);
};
require.extensions['.ts'] = function (module, filename) {
  let source = fs.readFileSync(filename, 'utf8');
  if (filename.endsWith('stripe-billing.ts')) source = source.replace('const reason = error instanceof Error &&', 'console.error("Underlying Stripe test error:", error); const reason = error instanceof Error &&');
  module._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
};
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const { processStripeEvent, getStripeSubscriptionStatus, cancelStripeSubscription } = require('../src/lib/stripe-billing.ts');
const { getAdminStripeSales } = require('../src/lib/admin-stripe-sales.ts');
const { resolveAdminStripeReview } = require('../src/lib/admin-stripe-review.ts');
const { createPixOrder } = require('../src/lib/asaas.ts');
const { activateDashboardTrial } = require('../src/lib/billing.ts');
process.env.ASAAS_ENVIRONMENT = 'sandbox';
process.env.ASAAS_API_KEY = 'test-local';
process.env.ASAAS_PIX_KEY = 'test-local';
process.env.ASAAS_WEBHOOK_TOKEN = 'test-local';
const tag = randomUUID().replaceAll('-', '');
const guild = `test_${tag}`;
const order = `order_${tag}`;
const sub = `sub_${tag}`;
const customer = `cus_${tag}`;
const now = Math.floor(Date.now() / 1000);
function event(type, object, suffix, created = now) { return { id: `evt_${tag}_${suffix}`, type, created, livemode: false, data: { object } }; }
function invoice(id, start, end) { periods.set(id, { start, end }); return { id, subscription: sub, customer, livemode: false, amount_paid: 500, currency: 'usd' }; }
async function run() {
  const marker = await pool.query('SELECT id FROM "CodexStripeDisposableTestMarker" WHERE id=$1', ['codex-stripe-tests-20261201']);
  if (marker.rowCount !== 1) throw Error('Disposable test database marker missing');
  // Mirror the bot migration's production immutability trigger in this
  // explicitly disposable database, so replay tests exercise the real failure mode.
  await pool.query(`CREATE OR REPLACE FUNCTION "prevent_billing_payment_timeline_mutation"() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'BillingPaymentTimelineEntry is immutable'; END;
    $$ LANGUAGE plpgsql`);
  await pool.query('DROP TRIGGER IF EXISTS "BillingPaymentTimelineEntry_immutable" ON "BillingPaymentTimelineEntry"');
  await pool.query(`CREATE TRIGGER "BillingPaymentTimelineEntry_immutable"
    BEFORE UPDATE OR DELETE ON "BillingPaymentTimelineEntry"
    FOR EACH ROW EXECUTE FUNCTION "prevent_billing_payment_timeline_mutation"()`);
  const immutableTrigger = await pool.query(`SELECT 1 FROM pg_trigger WHERE tgname='BillingPaymentTimelineEntry_immutable' AND NOT tgisinternal`);
  assert.equal(immutableTrigger.rowCount, 1, 'the bot migration immutability trigger is installed for this test');
  await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [guild]);
  const created = await pool.query(`INSERT INTO "BillingSubscription" ("guildId",product,provider,status,"externalSubscriptionId","externalCustomerId",metadata,"updatedAt") VALUES ($1,'BUNDLE','STRIPE','PAST_DUE',$2,$3,$4,NOW()) RETURNING id`, [guild, sub, customer, { environment: 'sandbox', durationMonths: 1 }]);
  const sid = created.rows[0].id;
  await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"subscriptionId","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PENDING',$3,NOW()+interval '1 day',NOW())`, [order, guild, sid]);
  await pool.query(`INSERT INTO "GuildEntitlement" ("guildId",feature,source,"subscriptionId",active,"updatedAt") VALUES ($1,'EVENTS','SUBSCRIPTION',$2,false,NOW())`, [guild, sid]);
  await assert.rejects(createPixOrder(guild, 'tester', 1), { message: 'order_in_progress' });
  assert.equal((await activateDashboardTrial(guild, 'tester')).reason, 'pending_payment');
  console.log('PASS pending Stripe order blocks Asaas PIX and trial');
  subscription = { id: sub, livemode: false, customer, status: 'active', cancel_at_period_end: false, metadata: { orderId: order, guildId: guild, environment: 'sandbox', durationMonths: '1' }, items: { data: [{ quantity: 1, price: { currency: 'usd', unit_amount: 500, recurring: { interval: 'month', interval_count: 1 } } }] } };
  const first = invoice(`in_first_${tag}`, now - 100, now + 10000);
  await processStripeEvent(event('invoice.paid', first, 'first'));
  await processStripeEvent(event('invoice.paid', first, 'first'));
  await processStripeEvent(event('invoice.paid', first, 'first_other_event'));
  let rows = await pool.query('SELECT status,"providerInvoiceId" FROM "BillingPaymentOrder" WHERE "guildId"=$1', [guild]);
  assert.equal(rows.rowCount, 1); assert.equal(rows.rows[0].status, 'PAID'); assert.equal(rows.rows[0].providerInvoiceId, first.id);
  const audit = await pool.query('SELECT action,reason,"afterState" FROM "AdminAuditLog" WHERE "targetGuildId"=$1 ORDER BY id', [guild]);
  assert.equal(audit.rows.filter(row => row.action === 'STRIPE_PAYMENT_CONFIRMED' && row.reason === 'INITIAL_INVOICE_PAID').length, 1);
  assert.equal(audit.rows.filter(row => row.action === 'STRIPE_WEBHOOK_REPLAY' && row.reason === 'REPLAY_IGNORED').length, 1);
  assert.equal(audit.rows.filter(row => row.action === 'STRIPE_WEBHOOK_REPLAY' && row.reason === 'INVOICE_ALREADY_PROCESSED').length, 1);
  assert.equal(audit.rows.filter(row => row.action === 'STRIPE_WEBHOOK_REPLAY').every(row => row.afterState.ignored === true), true);
  console.log('PASS initial invoice and event/invoice replays');
  const renewal = invoice(`in_renew_${tag}`, now + 10000, now + 20000);
  await Promise.all([processStripeEvent(event('invoice.paid', renewal, 'renew1')), processStripeEvent(event('invoice.paid', renewal, 'renew2'))]);
  rows = await pool.query('SELECT "providerInvoiceId" FROM "BillingPaymentOrder" WHERE "guildId"=$1', [guild]);
  assert.equal(rows.rowCount, 2); assert.equal(rows.rows.filter(r => r.providerInvoiceId === renewal.id).length, 1);
  console.log('PASS concurrent renewal invoice deduplication');
  const old = invoice(`in_old_${tag}`, now - 10000, now + 5000);
  await processStripeEvent(event('invoice.paid', old, 'old'));
  let state = await pool.query('SELECT "currentPeriodEnd" AT TIME ZONE \'UTC\' AS ending FROM "BillingSubscription" WHERE id=$1', [sid]);
  assert.equal(state.rows[0].ending.getTime(), (now + 20000) * 1000);
  console.log('PASS out-of-order invoice preserves newest period');
  await processStripeEvent(event('invoice.payment_failed', renewal, 'failed'));
  state = await pool.query('SELECT status,"currentPeriodEnd" AT TIME ZONE \'UTC\' AS ending FROM "BillingSubscription" WHERE id=$1', [sid]);
  assert.equal(state.rows[0].status, 'ACTIVE'); assert.equal(state.rows[0].ending.getTime(), (now + 20000) * 1000);
  console.log('PASS failed renewal preserves paid access');

  const expiredGuild = `expired_${tag}`;
  const expiredOrder = `expired_order_${tag}`;
  const expiredCheckoutId = `cs_expired_${tag}`;
  await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [expiredGuild]);
  await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"providerCheckoutId","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PENDING',$3,NOW()+interval '1 day',NOW())`, [expiredOrder, expiredGuild, expiredCheckoutId]);
  checkoutSessions.set(expiredCheckoutId, { id: expiredCheckoutId, livemode: false, status: 'expired', payment_status: 'unpaid', client_reference_id: expiredOrder, metadata: { orderId: expiredOrder, guildId: expiredGuild, environment: 'sandbox' }, subscription: null });
  const expiredEvent = event('checkout.session.expired', checkoutSessions.get(expiredCheckoutId), 'checkout_expired');
  await processStripeEvent(expiredEvent);
  rows = await pool.query('SELECT status FROM "BillingPaymentOrder" WHERE id=$1', [expiredOrder]);
  assert.equal(rows.rows[0].status, 'EXPIRED');
  let expirationAudit = await pool.query('SELECT action,reason,"afterState" FROM "AdminAuditLog" WHERE "targetGuildId"=$1', [expiredGuild]);
  assert.equal(expirationAudit.rowCount, 1);
  assert.equal(expirationAudit.rows[0].action, 'STRIPE_CHECKOUT_EXPIRED');
  assert.equal(expirationAudit.rows[0].reason, 'CHECKOUT_SESSION_EXPIRED');
  assert.equal(expirationAudit.rows[0].afterState.orderId, expiredOrder);
  assert.equal(expirationAudit.rows[0].afterState.eventId, expiredEvent.id);
  await processStripeEvent(expiredEvent);
  expirationAudit = await pool.query('SELECT action FROM "AdminAuditLog" WHERE "targetGuildId"=$1', [expiredGuild]);
  assert.equal(expirationAudit.rowCount, 2);
  assert.equal(expirationAudit.rows.filter(row => row.action === 'STRIPE_CHECKOUT_EXPIRED').length, 1);
  await processStripeEvent(event('checkout.session.expired', checkoutSessions.get(expiredCheckoutId), 'checkout_expired_other_event'));
  expirationAudit = await pool.query('SELECT action FROM "AdminAuditLog" WHERE "targetGuildId"=$1', [expiredGuild]);
  assert.equal(expirationAudit.rows.filter(row => row.action === 'STRIPE_CHECKOUT_EXPIRED').length, 1);

  const paidCheckoutId = `cs_paid_${tag}`;
  const paidOrder = `paid_checkout_order_${tag}`;
  await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"providerCheckoutId","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PAID',$3,NOW(),NOW())`, [paidOrder, expiredGuild, paidCheckoutId]);
  checkoutSessions.set(paidCheckoutId, { id: paidCheckoutId, livemode: false, status: 'expired', payment_status: 'unpaid', client_reference_id: paidOrder, metadata: { orderId: paidOrder, guildId: expiredGuild, environment: 'sandbox' }, subscription: null });
  await processStripeEvent(event('checkout.session.expired', checkoutSessions.get(paidCheckoutId), 'checkout_expired_after_paid'));
  rows = await pool.query('SELECT status FROM "BillingPaymentOrder" WHERE id=$1', [paidOrder]);
  assert.equal(rows.rows[0].status, 'PAID');
  expirationAudit = await pool.query('SELECT action FROM "AdminAuditLog" WHERE "targetGuildId"=$1', [expiredGuild]);
  assert.equal(expirationAudit.rows.filter(row => row.action === 'STRIPE_CHECKOUT_EXPIRED').length, 1);
  console.log('PASS checkout expiration audit and replay idempotency');

  await pool.query('UPDATE "BillingSubscription" SET metadata=metadata || $2::jsonb WHERE id=$1', [sid, JSON.stringify({ recurring: true })]);
  await assert.rejects(createPixOrder(guild, 'tester', 1), { message: 'order_in_progress' });
  assert.equal((await activateDashboardTrial(guild, 'tester')).reason, 'paid_subscription');
  console.log('PASS Stripe recurring subscription blocks Asaas PIX and trial');
  subscription = { ...subscription, status: 'canceled', cancel_at_period_end: false };
  await processStripeEvent(event('customer.subscription.deleted', subscription, 'cancel', now + 10));
  state = await pool.query('SELECT s.status,s."cancelAtPeriodEnd",s.metadata->>\'state\' AS state,e.active,e."validUntil" AT TIME ZONE \'UTC\' AS ending FROM "BillingSubscription" s JOIN "GuildEntitlement" e ON e."subscriptionId"=s.id WHERE s.id=$1', [sid]);
  assert.equal(state.rows[0].status, 'ACTIVE'); assert.equal(state.rows[0].cancelAtPeriodEnd, false); assert.equal(state.rows[0].state, 'CANCELING');
  assert.equal(state.rows[0].active, true); assert.equal(state.rows[0].ending.getTime(), (now + 20000) * 1000);
  let renewalStatus = await getStripeSubscriptionStatus(guild);
  assert.equal(renewalStatus.canCancel, false); assert.equal(renewalStatus.cancellationConfirmed, true); assert.equal(renewalStatus.cancelAtPeriodEnd, false);
  const updatesBeforeReconcile = subscriptionUpdates;
  const reconciled = await cancelStripeSubscription(guild, 'tester');
  assert.equal(reconciled.cancelAtPeriodEnd, false); assert.equal(reconciled.cancellationConfirmed, true);
  assert.equal(subscriptionUpdates, updatesBeforeReconcile, 'already-canceled provider subscription must not be updated again');
  const reconciledAgain = await cancelStripeSubscription(guild, 'tester');
  assert.equal(reconciledAgain.cancellationConfirmed, true);
  const cancellationAudits = await pool.query('SELECT action,reason FROM "AdminAuditLog" WHERE "targetGuildId"=$1 AND action=\'STRIPE_SUBSCRIPTION_CANCELLATION_RECONCILED\'', [guild]);
  assert.equal(cancellationAudits.rowCount, 0, 'already synchronized cancellation must not generate another audit');
  state = await pool.query('SELECT s.status,s."cancelAtPeriodEnd",e.active,e."validUntil" AT TIME ZONE \'UTC\' AS ending FROM "BillingSubscription" s JOIN "GuildEntitlement" e ON e."subscriptionId"=s.id WHERE s.id=$1', [sid]);
  assert.equal(state.rows[0].status, 'ACTIVE'); assert.equal(state.rows[0].cancelAtPeriodEnd, false); assert.equal(state.rows[0].active, true);
  assert.equal(state.rows[0].ending.getTime(), (now + 20000) * 1000);
  console.log('PASS externally canceled subscription hides renewal and reconciles idempotently without removing paid access');
  const externallyCanceledSubscription = subscription;
  const scheduledGuild = `scheduled_${tag}`;
  const scheduledOrder = `scheduled_order_${tag}`;
  const scheduledSub = `sub_scheduled_${tag}`;
  await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [scheduledGuild]);
  const scheduledLocal = await pool.query(`INSERT INTO "BillingSubscription" ("guildId",product,provider,status,"externalSubscriptionId","externalCustomerId",metadata,"updatedAt") VALUES ($1,'BUNDLE','STRIPE','ACTIVE',$2,$3,$4,NOW()) RETURNING id`, [scheduledGuild, scheduledSub, customer, { recurring: true, environment: 'sandbox', durationMonths: 1 }]);
  await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"subscriptionId","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PAID',$3,NOW()+interval '1 day',NOW())`, [scheduledOrder, scheduledGuild, scheduledLocal.rows[0].id]);
  subscription = { id: scheduledSub, livemode: false, customer, status: 'active', cancel_at_period_end: true, metadata: { orderId: scheduledOrder, guildId: scheduledGuild, environment: 'sandbox', durationMonths: '1' } };
  const updatesBeforeScheduledReconcile = subscriptionUpdates;
  const scheduledReconciliation = await cancelStripeSubscription(scheduledGuild, 'tester');
  assert.equal(scheduledReconciliation.cancelAtPeriodEnd, true); assert.equal(scheduledReconciliation.cancellationConfirmed, true);
  assert.equal(subscriptionUpdates, updatesBeforeScheduledReconcile, 'already-scheduled provider cancellation must not be updated again');
  renewalStatus = await getStripeSubscriptionStatus(scheduledGuild);
  assert.equal(renewalStatus.canCancel, false); assert.equal(renewalStatus.cancellationConfirmed, true); assert.equal(renewalStatus.cancelAtPeriodEnd, true);
  const scheduledAudit = await pool.query('SELECT action,reason FROM "AdminAuditLog" WHERE "targetGuildId"=$1', [scheduledGuild]);
  assert.equal(scheduledAudit.rows[0].action, 'STRIPE_SUBSCRIPTION_CANCELLATION_RECONCILED');
  assert.equal(scheduledAudit.rows[0].reason, 'PROVIDER_ALREADY_SCHEDULED');
  await pool.query('UPDATE "BillingSubscription" SET metadata=$2,"cancelAtPeriodEnd"=false WHERE id=$1', [scheduledLocal.rows[0].id, { recurring: true, environment: 'sandbox', durationMonths: 1 }]);
  subscription = { ...subscription, status: 'active', cancel_at_period_end: false };
  cancelDuringUpdate = true;
  const racedCancellation = await cancelStripeSubscription(scheduledGuild, 'tester');
  assert.equal(racedCancellation.cancellationConfirmed, true);
  assert.equal(racedCancellation.cancelAtPeriodEnd, false);
  assert.equal((await getStripeSubscriptionStatus(scheduledGuild)).canCancel, false);
  console.log('PASS dashboard cancellation racing Stripe update is reconciled');
  subscription = externallyCanceledSubscription;
  console.log('PASS already-scheduled provider cancellation reconciles without a duplicate Stripe update');
  const paidCharge = { id: `ch_pi_${first.id}`, payment_intent: `pi_${first.id}`, invoice: first.id, livemode: false, refunded: true, amount_refunded: 500, amount: 500, currency: 'usd' };
  charges.set(paidCharge.payment_intent, paidCharge);
  const refund = { id: `re_${tag}_full`, charge: paidCharge.id, payment_intent: paidCharge.payment_intent, amount: 500, currency: 'usd', status: 'succeeded', reason: 'requested_by_customer' };
  refundsByCharge.set(paidCharge.id, [refund]); refundRecords.set(refund.id, refund);
  const totalsBeforeRefund = (await getAdminStripeSales()).totals.find(row => row.environment === 'sandbox' && row.currency === 'USD');
  assert.ok(totalsBeforeRefund);
  await processStripeEvent(event('charge.refunded', paidCharge, 'refund_after_grant'));
  state = await pool.query('SELECT p."reviewReason",s.status,e.active,e."validUntil" AT TIME ZONE \'UTC\' AS ending FROM "BillingPaymentOrder" p JOIN "BillingSubscription" s ON s.id=p."subscriptionId" JOIN "GuildEntitlement" e ON e."subscriptionId"=s.id WHERE p.id=$1', [order]);
  assert.equal(state.rows[0].reviewReason, 'REFUND_OR_DISPUTE'); assert.equal(state.rows[0].status, 'ACTIVE'); assert.equal(state.rows[0].active, true); assert.equal(state.rows[0].ending.getTime(), (now + 20000) * 1000);
  let localRefunds = await pool.query('SELECT "providerRefundId",status::text,"amountCents",currency FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [order]);
  assert.equal(localRefunds.rowCount, 1); assert.equal(localRefunds.rows[0].providerRefundId, refund.id); assert.equal(localRefunds.rows[0].status, 'DONE'); assert.equal(localRefunds.rows[0].amountCents, 500);
  await processStripeEvent(event('charge.refunded', paidCharge, 'refund_after_grant'));
  localRefunds = await pool.query('SELECT "providerRefundId" FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [order]);
  assert.equal(localRefunds.rowCount, 1);
  const sales = await getAdminStripeSales({ search: order });
  const refundedOrder = sales.orders.find(row => row.id === order);
  assert.ok(refundedOrder); assert.equal(refundedOrder.refundedCents, '500'); assert.equal(refundedOrder.netCents, '0');
  const sandboxUsd = sales.totals.find(row => row.environment === 'sandbox' && row.currency === 'USD');
  assert.ok(sandboxUsd); assert.equal(sandboxUsd.grossCents, totalsBeforeRefund.grossCents);
  assert.equal(BigInt(sandboxUsd.refundedCents), BigInt(totalsBeforeRefund.refundedCents) + 500n);
  assert.equal(BigInt(sandboxUsd.netCents), BigInt(totalsBeforeRefund.netCents) - 500n);
  console.log('PASS completed refund ledger, exact replay idempotency, and sales reconciliation without revoking entitlement');

  // A canceled refund moves DONE -> FAILED. It must leave totals excluded while
  // the review is open, then restore the paid amount after explicit resolution.
  const canceledPaidRefund = { ...refund, status: 'canceled' };
  refundRecords.set(canceledPaidRefund.id, canceledPaidRefund);
  refundsByCharge.set(paidCharge.id, [canceledPaidRefund]);
  charges.set(paidCharge.payment_intent, { ...paidCharge, refunded: false, amount_refunded: 0 });
  await processStripeEvent(event('refund.failed', canceledPaidRefund, 'completed_refund_canceled'));
  localRefunds = await pool.query('SELECT status::text FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1 AND "providerRefundId"=$2', [order, refund.id]);
  assert.equal(localRefunds.rows[0].status, 'FAILED');
  let resolvedSales = await getAdminStripeSales({ search: order });
  let canceledOrder = resolvedSales.orders.find(row => row.id === order);
  assert.ok(canceledOrder);
  assert.equal(canceledOrder.reviewState, 'OPEN');
  assert.equal(canceledOrder.netCents, null, 'an open canceled-refund review remains excluded');
  let totalsAfterCanceledRefund = resolvedSales.totals.find(row => row.environment === 'sandbox' && row.currency === 'USD');
  assert.equal(totalsAfterCanceledRefund.grossCents, (BigInt(totalsBeforeRefund.grossCents) - 500n).toString());
  assert.equal(totalsAfterCanceledRefund.netCents, (BigInt(totalsBeforeRefund.netCents) - 500n).toString());
  await resolveAdminStripeReview(order, 'Test: refund cancellation confirmed in Stripe.', 'tester');
  resolvedSales = await getAdminStripeSales({ search: order });
  canceledOrder = resolvedSales.orders.find(row => row.id === order);
  assert.ok(canceledOrder);
  assert.equal(canceledOrder.reviewState, 'RESOLVED');
  assert.equal(canceledOrder.refundedCents, '0');
  assert.equal(canceledOrder.netCents, '500');
  totalsAfterCanceledRefund = resolvedSales.totals.find(row => row.environment === 'sandbox' && row.currency === 'USD');
  assert.equal(totalsAfterCanceledRefund.grossCents, totalsBeforeRefund.grossCents);
  assert.equal(totalsAfterCanceledRefund.refundedCents, totalsBeforeRefund.refundedCents);
  assert.equal(totalsAfterCanceledRefund.netCents, totalsBeforeRefund.netCents);
  console.log('PASS canceled refund stays excluded while open and restores gross/net after review resolution');

  // Resolved reviews with either a dispute event or recorded evidence mismatch
  // remain excluded from totals; resolution is administrative acknowledgment,
  // not a financial override.
  for (const kind of ['dispute', 'mismatch', 'pending_mixed']) {
    const riskGuild = `${kind}_totals_${tag}`;
    const riskOrder = `${kind}_totals_order_${tag}`;
    const riskPi = `pi_${riskOrder}`;
    await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [riskGuild]);
    await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"reviewState","reviewReason","providerPaymentId","paidAt","expiresAt","updatedAt")
      VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PAID','RESOLVED','REFUND_OR_DISPUTE',$3,NOW(),NOW()+interval '1 day',NOW())`, [riskOrder, riskGuild, riskPi]);
    await pool.query(`INSERT INTO "BillingPaymentRefund" ("paymentOrderId","idempotencyKey","amountCents",currency,status,"providerRefundId","providerPaymentId",reason,"requestedAt","processedAt","failedAt","updatedAt")
      VALUES ($1,$2,500,'USD','FAILED',$3,$4,'STRIPE_REFUND_CANCELED',NOW(),NOW(),NOW(),NOW())`, [riskOrder, `stripe-refund:${riskOrder}`, `re_${riskOrder}`, riskPi]);
    await pool.query(`INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt","providerEventType",reason,metadata)
      VALUES ($1,'WEBHOOK',NOW(),'refund.failed','REFUND_OR_DISPUTE',$2::jsonb)`, [riskOrder, kind === 'mismatch' ? { reconciliationMismatch: true } : {}]);
    if (kind === 'dispute') {
      await pool.query(`INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt","providerEventType",reason)
        VALUES ($1,'WEBHOOK',NOW(),'charge.dispute.created','REFUND_OR_DISPUTE')`, [riskOrder]);
    }
    if (kind === 'pending_mixed') {
      await pool.query(`INSERT INTO "BillingPaymentRefund" ("paymentOrderId","idempotencyKey","amountCents",currency,status,"providerRefundId","providerPaymentId",reason,"requestedAt","updatedAt")
        VALUES ($1,$2,100,'USD','PROCESSING',$3,$4,'STRIPE_REFUND_PENDING',NOW(),NOW())`, [riskOrder, `stripe-refund:pending:${riskOrder}`, `re_pending_${riskOrder}`, riskPi]);
      await pool.query(`INSERT INTO "BillingPaymentRefund" ("paymentOrderId","idempotencyKey","amountCents",currency,status,"providerRefundId","providerPaymentId",reason,"requestedAt","updatedAt")
        VALUES ($1,$2,100,'USD','DONE',$3,$4,'STRIPE_REFUND_SUCCEEDED',NOW(),NOW())`, [riskOrder, `stripe-refund:done:${riskOrder}`, `re_done_${riskOrder}`, riskPi]);
    }
    const protectedSales = await getAdminStripeSales({ search: riskOrder });
    assert.equal(protectedSales.orders[0].netCents, null, `${kind} review remains excluded after resolution`);
  }
  console.log('PASS resolved dispute, reconciliation-mismatch, and mixed pending refund reviews remain excluded from totals');

  // A RESOLVED review can restore sales only with signed, per-dispute `won`
  // evidence. The status may arrive out of order or be recovered by replaying
  // an already-processed `charge.dispute.closed` webhook.
  async function makeDisputeReview(name, reviewState = 'OPEN') {
    const guildId = `dispute_${name}_${tag}`;
    const orderId = `dispute_${name}_order_${tag}`;
    const paymentId = `pi_${orderId}`;
    await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [guildId]);
    await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"reviewState","reviewReason","providerPaymentId","paidAt","expiresAt","updatedAt")
      VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PAID',$3,'REFUND_OR_DISPUTE',$4,NOW(),NOW()+interval '1 day',NOW())`, [orderId, guildId, reviewState, paymentId]);
    return { guildId, orderId, paymentId };
  }
  async function addDisputeTimeline(orderId, disputeId, type, status = null, webhookEventId = null, reason = type === 'charge.dispute.closed' && (status === 'won' || status === null) ? 'DISPUTE_NO_CURRENT_RISK' : 'REFUND_OR_DISPUTE') {
    await pool.query(`INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt","providerEventType",reason,"webhookEventId",metadata)
      VALUES ($1,'WEBHOOK',NOW(),$2,$3,$4,$5::jsonb)`, [orderId, type, reason, webhookEventId,
      { disputeId, ...(status ? { disputeStatus: status, disputeEvidenceSource: 'STRIPE_SIGNED_WEBHOOK' } : {}) }]);
  }

  const winner = await makeDisputeReview('winner');
  await addDisputeTimeline(winner.orderId, `du_a_${tag}`, 'charge.dispute.created');
  await addDisputeTimeline(winner.orderId, `du_a_${tag}`, 'charge.dispute.closed', 'won');
  await resolveAdminStripeReview(winner.orderId, 'Test: Stripe closed the dispute as won.', 'tester');
  let winnerSales = await getAdminStripeSales({ search: winner.orderId });
  assert.equal(winnerSales.orders[0].netCents, '500');
  let totalsAfterWin = winnerSales.totals.find(row => row.environment === 'sandbox' && row.currency === 'USD');
  assert.equal(totalsAfterWin.grossCents, (BigInt(totalsBeforeRefund.grossCents) + 500n).toString());
  assert.equal(totalsAfterWin.netCents, (BigInt(totalsBeforeRefund.netCents) + 500n).toString());

  const multi = await makeDisputeReview('multi');
  await addDisputeTimeline(multi.orderId, `du_b1_${tag}`, 'charge.dispute.created');
  await addDisputeTimeline(multi.orderId, `du_b1_${tag}`, 'charge.dispute.closed', 'won');
  await addDisputeTimeline(multi.orderId, `du_b2_${tag}`, 'charge.dispute.created');
  await resolveAdminStripeReview(multi.orderId, 'Test: waiting for all disputes to close.', 'tester');
  let multiSales = await getAdminStripeSales({ search: multi.orderId });
  assert.equal(multiSales.orders[0].netCents, null, 'a second open dispute keeps the order excluded');
  await addDisputeTimeline(multi.orderId, `du_b2_${tag}`, 'charge.dispute.closed', 'won');
  multiSales = await getAdminStripeSales({ search: multi.orderId });
  assert.equal(multiSales.orders[0].netCents, '500', 'all distinct disputes must have won');

  const loser = await makeDisputeReview('loser', 'RESOLVED');
  const lostDisputeId = `du_lost_${tag}`;
  await addDisputeTimeline(loser.orderId, lostDisputeId, 'charge.dispute.created');
  const closedLostReplay = event('charge.dispute.closed', { id: lostDisputeId, charge: `ch_${loser.paymentId}`, payment_intent: loser.paymentId, status: 'lost', livemode: false }, 'closed_dispute_lost_replay', now + 6);
  const lostHook = await pool.query(`INSERT INTO "BillingWebhookEvent" (provider,"externalEventId",status,payload,"providerEventType","providerPaymentId","paymentOrderId","providerEventAt","processedAt")
    VALUES ('STRIPE',$1,'PROCESSED',$2::jsonb,$3,$4,$5,to_timestamp($6),NOW()) RETURNING id`, [closedLostReplay.id,
    { id: closedLostReplay.id, type: closedLostReplay.type, created: closedLostReplay.created, objectId: lostDisputeId, paymentId: loser.paymentId, chargeId: `ch_${loser.paymentId}`, subscriptionId: null, livemode: false }, closedLostReplay.type, loser.paymentId, loser.orderId, closedLostReplay.created]);
  await addDisputeTimeline(loser.orderId, lostDisputeId, 'charge.dispute.closed', null, lostHook.rows[0].id);
  await processStripeEvent(closedLostReplay);
  const lostPayload = await pool.query(`SELECT payload FROM "BillingWebhookEvent" WHERE id=$1`, [lostHook.rows[0].id]);
  assert.equal(lostPayload.rows[0].payload.disputeStatus, 'lost', 'lost replay is recorded as signed evidence too');
  const loserSales = await getAdminStripeSales({ search: loser.orderId });
  assert.equal(loserSales.orders[0].netCents, null, 'a lost dispute never returns to sales totals');

  const unsafeWinner = await makeDisputeReview('winner_other_risk', 'RESOLVED');
  await addDisputeTimeline(unsafeWinner.orderId, `du_unsafe_${tag}`, 'charge.dispute.closed', 'won', null, 'REFUND_OR_DISPUTE');
  const unsafeWinnerSales = await getAdminStripeSales({ search: unsafeWinner.orderId });
  assert.equal(unsafeWinnerSales.orders[0].netCents, null, 'a won dispute with detected financial risk remains excluded');

  const contradictedWinner = await makeDisputeReview('winner_contradicted', 'RESOLVED');
  await addDisputeTimeline(contradictedWinner.orderId, `du_contradicted_${tag}`, 'charge.dispute.closed', 'won');
  await addDisputeTimeline(contradictedWinner.orderId, `du_contradicted_${tag}`, 'charge.dispute.closed', 'lost');
  const contradictedWinnerSales = await getAdminStripeSales({ search: contradictedWinner.orderId });
  assert.equal(contradictedWinnerSales.orders[0].netCents, null, 'conflicting terminal outcomes remain excluded');

  const replayWon = await makeDisputeReview('replay_won');
  const replayDisputeId = `du_replay_${tag}`;
  const closedReplay = event('charge.dispute.closed', { id: replayDisputeId, charge: `ch_${replayWon.paymentId}`, payment_intent: replayWon.paymentId, status: 'won', livemode: false }, 'closed_dispute_replay', now + 5);
  const replayHook = await pool.query(`INSERT INTO "BillingWebhookEvent" (provider,"externalEventId",status,payload,"providerEventType","providerPaymentId","paymentOrderId","providerEventAt","processedAt")
    VALUES ('STRIPE',$1,'PROCESSED',$2::jsonb,$3,$4,$5,to_timestamp($6),NOW()) RETURNING id`, [closedReplay.id,
    { id: closedReplay.id, type: closedReplay.type, created: closedReplay.created, objectId: replayDisputeId, paymentId: replayWon.paymentId, chargeId: `ch_${replayWon.paymentId}`, subscriptionId: null, livemode: false }, closedReplay.type, replayWon.paymentId, replayWon.orderId, closedReplay.created]);
  await addDisputeTimeline(replayWon.orderId, replayDisputeId, 'charge.dispute.closed', null, replayHook.rows[0].id);
  const replayTimelineBefore = await pool.query(`SELECT metadata FROM "BillingPaymentTimelineEntry" WHERE "webhookEventId"=$1`, [replayHook.rows[0].id]);
  await processStripeEvent(closedReplay);
  const replayTimelineAfter = await pool.query(`SELECT metadata FROM "BillingPaymentTimelineEntry" WHERE "webhookEventId"=$1`, [replayHook.rows[0].id]);
  assert.deepEqual(replayTimelineAfter.rows[0].metadata, replayTimelineBefore.rows[0].metadata, 'replay must preserve append-only timeline evidence');
  const replayPayload = await pool.query(`SELECT payload FROM "BillingWebhookEvent" WHERE id=$1`, [replayHook.rows[0].id]);
  assert.equal(replayPayload.rows[0].payload.disputeStatus, 'won', 'replay adds signed outcome to the sanitized webhook ledger');
  await resolveAdminStripeReview(replayWon.orderId, 'Test: Stripe replay confirms the dispute was won.', 'tester');
  const replayWinnerSales = await getAdminStripeSales({ search: replayWon.orderId });
  assert.equal(replayWinnerSales.orders[0].netCents, '500', 'replay enriches old timeline rows with signed terminal status');

  const guardedWinner = await makeDisputeReview('winner_pending_refund', 'RESOLVED');
  await addDisputeTimeline(guardedWinner.orderId, `du_pending_${tag}`, 'charge.dispute.created');
  await addDisputeTimeline(guardedWinner.orderId, `du_pending_${tag}`, 'charge.dispute.closed', 'won');
  await pool.query(`INSERT INTO "BillingPaymentRefund" ("paymentOrderId","idempotencyKey","amountCents",currency,status,"providerRefundId","providerPaymentId",reason,"requestedAt","updatedAt")
    VALUES ($1,$2,100,'USD','PROCESSING',$3,$4,'STRIPE_REFUND_PENDING',NOW(),NOW())`, [guardedWinner.orderId, `stripe-refund:${guardedWinner.orderId}`, `re_pending_${guardedWinner.orderId}`, guardedWinner.paymentId]);
  const pendingWinnerSales = await getAdminStripeSales({ search: guardedWinner.orderId });
  assert.equal(pendingWinnerSales.orders[0].netCents, null, 'pending refunds still block the order even after a won dispute');
  const mismatchedWinner = await makeDisputeReview('winner_mismatch', 'RESOLVED');
  await addDisputeTimeline(mismatchedWinner.orderId, `du_mismatch_${tag}`, 'charge.dispute.created');
  await addDisputeTimeline(mismatchedWinner.orderId, `du_mismatch_${tag}`, 'charge.dispute.closed', 'won');
  await pool.query(`INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt","providerEventType",reason,metadata)
    VALUES ($1,'WEBHOOK',NOW(),'charge.dispute.updated','REFUND_OR_DISPUTE',$2::jsonb)`, [mismatchedWinner.orderId, { reconciliationMismatch: true }]);
  const mismatchedWinnerSales = await getAdminStripeSales({ search: mismatchedWinner.orderId });
  assert.equal(mismatchedWinnerSales.orders[0].netCents, null, 'reconciliation mismatch blocks even a won dispute');
  console.log('PASS immutable timeline trigger, won/lost dispute replays, and review accounting remain safely classified');

  const replayOrder = `replay_refund_order_${tag}`;
  const replayPi = `pi_${tag}_replay_refund`;
  const replayCharge = { id: `ch_${tag}_replay_refund`, payment_intent: replayPi, invoice: null, livemode: false, refunded: true, amount_refunded: 500, amount: 500, currency: 'usd' };
  const replayRefund = { id: `re_${tag}_replay_refund`, charge: replayCharge.id, payment_intent: replayPi, amount: 500, currency: 'usd', status: 'succeeded', reason: 'requested_by_customer' };
  await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"subscriptionId","providerPaymentId","paidAt","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PAID',$3,$4,NOW(),NOW()+interval '1 day',NOW())`, [replayOrder, guild, sid, replayPi]);
  charges.set(replayPi, replayCharge); refundsByCharge.set(replayCharge.id, [replayRefund]);
  const replay = event('charge.refunded', replayCharge, 'historical_refund_replay');
  await pool.query(`INSERT INTO "BillingWebhookEvent" (provider,"externalEventId",status,payload,"providerEventType","providerPaymentId","paymentOrderId","providerEventAt","processedAt")
    VALUES ('STRIPE',$1,'PROCESSED',$2::jsonb,'charge.refunded',$3,$4,to_timestamp($5),NOW())`, [replay.id,
    { id: replay.id, type: replay.type, created: replay.created, objectId: replayCharge.id, paymentId: replayPi, chargeId: replayCharge.id, subscriptionId: null, livemode: false }, replayPi, replayOrder, replay.created]);
  await processStripeEvent(replay);
  let repaired = await pool.query('SELECT "providerRefundId",status::text FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [replayOrder]);
  assert.equal(repaired.rowCount, 1); assert.equal(repaired.rows[0].providerRefundId, replayRefund.id); assert.equal(repaired.rows[0].status, 'DONE');
  const replayAudit = await pool.query('SELECT action,reason FROM "AdminAuditLog" WHERE "targetGuildId"=$1 ORDER BY id', [guild]);
  assert.equal(replayAudit.rows.filter(row => row.action === 'STRIPE_REFUND_RECONCILED_ON_REPLAY' && row.reason === 'MISSING_REFUND_RECORD_REPAIRED').length, 1);
  await processStripeEvent(replay);
  repaired = await pool.query('SELECT COUNT(*)::int AS n FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [replayOrder]);
  assert.equal(repaired.rows[0].n, 1);
  console.log('PASS previously processed charge.refunded event repairs missing ledger entry once');

  const refundGuild = `refund_${tag}`;
  const refundOrderId = `refund_order_${tag}`;
  const refundPi = `pi_${tag}_partial`;
  const refundChargeId = `ch_${tag}_partial`;
  await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [refundGuild]);
  const refundSubscription = await pool.query(`INSERT INTO "BillingSubscription" ("guildId",product,provider,status,"externalSubscriptionId","externalCustomerId",metadata,"updatedAt") VALUES ($1,'BUNDLE','STRIPE','ACTIVE',$2,$3,$4,NOW()) RETURNING id`, [refundGuild, `sub_${tag}_partial`, customer, { environment: 'sandbox', durationMonths: 1 }]);
  await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"subscriptionId","providerPaymentId","paidAt","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PAID',$3,$4,NOW(),NOW()+interval '1 day',NOW())`, [refundOrderId, refundGuild, refundSubscription.rows[0].id, refundPi]);
  const partialCharge = { id: refundChargeId, payment_intent: refundPi, livemode: false, refunded: false, amount_refunded: 200, amount: 500, currency: 'usd' };
  charges.set(refundPi, partialCharge);
  const partialRefund = { id: `re_${tag}_partial`, charge: refundChargeId, payment_intent: refundPi, amount: 200, currency: 'usd', status: 'pending', reason: 'requested_by_customer' };
  refundsByCharge.set(refundChargeId, [partialRefund]); refundRecords.set(partialRefund.id, partialRefund);
  await processStripeEvent(event('refund.created', partialRefund, 'partial_refund_pending'));
  let refundState = await pool.query('SELECT status::text,reason FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [refundOrderId]);
  assert.equal(refundState.rows[0].status, 'PROCESSING');
  partialRefund.status = 'succeeded';
  await processStripeEvent(event('refund.updated', partialRefund, 'partial_refund_succeeded'));
  await processStripeEvent(event('refund.updated', partialRefund, 'partial_refund_succeeded'));
  refundState = await pool.query('SELECT status::text FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [refundOrderId]);
  assert.equal(refundState.rows[0].status, 'DONE');
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1', [refundOrderId])).rows[0].n, 1);
  const partialSales = await getAdminStripeSales({ search: refundOrderId });
  assert.equal(partialSales.orders[0].refundedCents, '200'); assert.equal(partialSales.orders[0].netCents, '300');
  const canceledRefund = { id: `re_${tag}_canceled`, charge: refundChargeId, payment_intent: refundPi, amount: 100, currency: 'usd', status: 'canceled', reason: null };
  refundsByCharge.set(refundChargeId, [partialRefund, canceledRefund]); refundRecords.set(canceledRefund.id, canceledRefund);
  await processStripeEvent(event('refund.failed', canceledRefund, 'refund_canceled'));
  refundState = await pool.query('SELECT status::text,reason FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1 AND "providerRefundId"=$2', [refundOrderId, canceledRefund.id]);
  assert.equal(refundState.rows[0].status, 'FAILED'); assert.equal(refundState.rows[0].reason, 'STRIPE_REFUND_CANCELED');
  console.log('PASS pending-to-succeeded, duplicate update, and canceled refund accounting');

  for (const kind of ['refund', 'dispute']) {
    const suffix = `${kind}_${tag}`;
    const riskGuild = `guild_${suffix}`, riskOrder = `order_${suffix}`, riskSub = `sub_${suffix}`, riskInvoice = `in_${suffix}`;
    const pi = `pi_${riskInvoice}`, chargeId = `ch_${pi}`;
    await pool.query('INSERT INTO "Guilds" ("guildID") VALUES ($1)', [riskGuild]);
    const result = await pool.query(`INSERT INTO "BillingSubscription" ("guildId",product,provider,status,"externalSubscriptionId","externalCustomerId",metadata,"updatedAt") VALUES ($1,'BUNDLE','STRIPE','PAST_DUE',$2,$3,$4,NOW()) RETURNING id`, [riskGuild, riskSub, customer, { environment: 'sandbox', durationMonths: 1 }]);
    await pool.query(`INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"subscriptionId","expiresAt","updatedAt") VALUES ($1,$2,'tester',1,500,'USD','STRIPE','CREDIT_CARD','sandbox','PENDING',$3,NOW()+interval '1 day',NOW())`, [riskOrder, riskGuild, result.rows[0].id]);
    await pool.query(`INSERT INTO "GuildEntitlement" ("guildId",feature,source,"subscriptionId",active,"updatedAt") VALUES ($1,'EVENTS','SUBSCRIPTION',$2,false,NOW())`, [riskGuild, result.rows[0].id]);
    subscription = { ...subscription, id: riskSub, status: 'active', cancel_at_period_end: false, metadata: { orderId: riskOrder, guildId: riskGuild, environment: 'sandbox', durationMonths: '1' } };
    const charge = { id: chargeId, payment_intent: pi, livemode: false, refunded: false, amount_refunded: 0 };
    charges.set(pi, charge);
    const riskEvent = kind === 'refund' ? event('charge.refunded', charge, `${kind}_before`) : event('charge.dispute.created', { id: `dp_${suffix}`, charge: chargeId, livemode: false }, `${kind}_before`);
    await assert.rejects(processStripeEvent(riskEvent), { message: kind === 'refund' ? 'stripe_charge_refund_unmatched' : 'stripe_charge_risk_unmatched' });
    periods.set(riskInvoice, { start: now - 100, end: now + 10000 });
    await processStripeEvent(event('invoice.paid', { id: riskInvoice, subscription: riskSub, customer, livemode: false, amount_paid: 500, currency: 'usd' }, `${kind}_invoice`));
    const review = await pool.query('SELECT p."reviewState",p."reviewReason",s.status,s."currentPeriodEnd",e.active,e."validUntil" FROM "BillingPaymentOrder" p JOIN "BillingSubscription" s ON s.id=p."subscriptionId" JOIN "GuildEntitlement" e ON e."subscriptionId"=s.id WHERE p.id=$1', [riskOrder]);
    assert.equal(review.rows[0].reviewState, 'OPEN'); assert.equal(review.rows[0].reviewReason, 'REFUND_OR_DISPUTE'); assert.equal(review.rows[0].status, 'PAST_DUE'); assert.equal(review.rows[0].currentPeriodEnd, null); assert.equal(review.rows[0].active, false); assert.equal(review.rows[0].validUntil, null);
    console.log(`PASS ${kind} before invoice enters review without granting access`);
  }
}
// The database enforces immutable audit/timeline records. Dispose of the whole
// dedicated container after testing; do not disable triggers or delete records.
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await pool.end();
  if (globalThis.albionEventBotSitePool) await globalThis.albionEventBotSitePool.end();
});
