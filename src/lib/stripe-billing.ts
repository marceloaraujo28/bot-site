import "server-only";
import { randomUUID } from "crypto";
import Stripe from "stripe";
import { databasePool } from "@/lib/database";
import { hasActivePremium, lockGuildBilling } from "@/lib/billing";
import { paidAccessEnd } from "@/lib/paid-access-expiry";
import { configuredStripeEnvironment, stripeEnvironmentSqlLiteral, stripeModeMatches, stripeSecretKey } from "@/lib/stripe-environment";

const PRICES: Record<number, number> = { 1: 500, 6: 2300, 12: 4500 };
const PAYMENT_REVIEW_REASONS = new Set([
  "PAID_AFTER_EXPIRY", "ACTIVE_PREMIUM", "AMOUNT_MISMATCH", "UNMATCHED_PAYMENT",
  "PAYMENT_MISMATCH", "DUPLICATE_PAYMENT", "REFUND_OR_DISPUTE", "MANUAL_REVIEW",
]);

function stripeConfig() {
  const secretKey = stripeSecretKey(process.env.STRIPE_SECRET_KEY);
  return new Stripe(secretKey, { timeout: 10000, maxNetworkRetries: 1 });
}

function siteBaseUrl() {
  const raw = process.env.STRIPE_CHECKOUT_CALLBACK_BASE_URL;
  let url: URL;
  try { if (!raw) throw new Error(); url = new URL(raw); } catch { throw new Error("stripe_callback_configuration_unavailable"); }
  if (url.protocol !== "https:" || !url.hostname.includes(".") || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("stripe_callback_configuration_unavailable");
  }
  return url;
}

function id(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string") return value.id;
  return null;
}
function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
type PaidPeriod = { start: number; end: number };

async function paidInvoicePeriod(invoiceId: string, subscriptionId: string): Promise<PaidPeriod> {
  const stripe = stripeConfig();
  const lines = await stripe.invoices.listLineItems(invoiceId, { limit: 100 });
  const matching = lines.data.filter((line) => {
    const parentSubscription = line.parent?.subscription_item_details?.subscription;
    const legacySubscription = line.subscription;
    return id(parentSubscription) === subscriptionId || id(legacySubscription) === subscriptionId;
  });
  const recurringPeriods = matching
    .filter((line) => !line.parent?.subscription_item_details?.proration)
    .map((line) => line.period)
    .filter((period) => Number.isSafeInteger(period.start) && Number.isSafeInteger(period.end) && period.end > period.start);
  if (lines.has_more || recurringPeriods.length !== 1) throw new Error("stripe_invoice_period_unavailable");
  return recurringPeriods[0];
}

async function invoicePaymentIntent(invoiceId: string): Promise<string | null> {
  const payments = await stripeConfig().invoicePayments.list({ invoice: invoiceId, status: "paid", limit: 100 });
  if (payments.has_more) throw new Error("stripe_invoice_payments_incomplete");
  const ids = [...new Set(payments.data.map((payment) => id(payment.payment.payment_intent)).filter((value): value is string => Boolean(value)))];
  return ids.length === 1 ? ids[0] : null;
}

type StripePaymentRisk = { chargeIds: string[]; hasRisk: boolean };

async function stripePaymentRisk(stripe: Stripe, paymentIntentId: string): Promise<StripePaymentRisk> {
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (paymentIntent.id !== paymentIntentId || !stripeModeMatches(paymentIntent.livemode) || paymentIntent.status !== "succeeded") {
    throw new Error("stripe_payment_intent_not_authoritatively_paid");
  }
  const page = await stripe.charges.list({ payment_intent: paymentIntentId, limit: 100 });
  if (page.has_more || !page.data.length) throw new Error("stripe_charge_history_incomplete");
  const charges = page.data;
  if (charges.some((charge) => !stripeModeMatches(charge.livemode) || id(charge.payment_intent) !== paymentIntentId)) {
    throw new Error("stripe_charge_identity_mismatch");
  }
  let hasRisk = charges.some((charge) => charge.refunded || charge.amount_refunded > 0);
  const chargeIds = charges.map((charge) => charge.id);
  const disputes = await stripe.disputes.list({ payment_intent: paymentIntentId, limit: 100 });
  if (disputes.has_more) throw new Error("stripe_dispute_history_incomplete");
  if (disputes.data.some((dispute) => !stripeModeMatches(dispute.livemode) || id(dispute.payment_intent) !== paymentIntentId || !chargeIds.includes(id(dispute.charge) ?? ""))) {
    throw new Error("stripe_dispute_identity_mismatch");
  }
  if (disputes.data.some((dispute) => dispute.status !== "won")) hasRisk = true;
  return { chargeIds, hasRisk };
}

async function hasPendingFinancialRisk(client: { query: typeof databasePool.query }, paymentIntentId: string, chargeIds: string[]) {
  const result = await client.query(
    `SELECT 1 FROM "BillingWebhookEvent" WHERE provider='STRIPE'
     AND ("providerPaymentId"=$1 OR payload->>'chargeId'=ANY($2::text[]))
     AND status <> 'PROCESSED'
     AND ("providerEventType"='charge.refunded' OR "providerEventType" LIKE 'refund.%' OR "providerEventType" LIKE 'charge.dispute.%') LIMIT 1`,
    [paymentIntentId, chargeIds],
  );
  return Boolean(result.rowCount);
}

async function hasTerminalUnpaidCheckout(stripe: Stripe, checkoutId: string | null, orderId: string, guildId: string, expectedSubscriptionId: string | null) {
  if (!checkoutId) return false;
  const session = await stripe.checkout.sessions.retrieve(checkoutId);
  if (!stripeModeMatches(session.livemode) || session.metadata?.orderId !== orderId || session.metadata?.guildId !== guildId || session.metadata?.environment !== configuredStripeEnvironment() || session.client_reference_id !== orderId) {
    throw new Error("stripe_checkout_identity_mismatch");
  }
  if (session.payment_status === "paid" || !["expired", "complete"].includes(session.status ?? "")) return false;

  const sessionSubscriptionId = id(session.subscription);
  if (sessionSubscriptionId && expectedSubscriptionId && sessionSubscriptionId !== expectedSubscriptionId) {
    throw new Error("stripe_checkout_subscription_mismatch");
  }
  const subscriptionId = sessionSubscriptionId ?? expectedSubscriptionId;
  if (session.status === "complete" && !subscriptionId) return false;
  if (session.status === "expired" && !subscriptionId) return true;

  if (!subscriptionId) return false;
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (subscription.id !== subscriptionId || !stripeModeMatches(subscription.livemode) || subscription.metadata.orderId !== orderId || subscription.metadata.guildId !== guildId) {
    throw new Error("stripe_checkout_subscription_identity_mismatch");
  }
  if (!["canceled", "incomplete_expired"].includes(subscription.status)) return false;

  // Open and uncollectible invoices can still be paid after cancellation. Check
  // every invoice, not just the latest, before allowing another checkout.
  const invoices = await stripe.invoices.list({ subscription: subscriptionId, limit: 100 });
  if (invoices.has_more) return false;
  if (invoices.data.some((invoice) => !stripeModeMatches(invoice.livemode) || invoice.status !== "void")) return false;
  return true;
}

async function reconcileExpiredStripeOrder(client: { query: typeof databasePool.query }, stripe: Stripe, guildId: string, orderId: string) {
  const selected = await client.query<{ id: string; status: string; providerCheckoutId: string | null; subscriptionId: number | null; externalSubscriptionId: string | null }>(
    `SELECT p.id,p.status,p."providerCheckoutId",p."subscriptionId",s."externalSubscriptionId"
     FROM "BillingPaymentOrder" p LEFT JOIN "BillingSubscription" s ON s.id=p."subscriptionId"
     WHERE p.id=$1 AND p."guildId"=$2 AND p.provider='STRIPE' AND p.environment=${stripeEnvironmentSqlLiteral()} FOR UPDATE OF p`, [orderId, guildId],
  );
  const order = selected.rows[0];
  if (!order || !["CREATING", "PENDING", "UNCERTAIN"].includes(order.status) || !order.subscriptionId) return false;
  const paid = await client.query(
    `SELECT 1 FROM "BillingPaymentOrder" WHERE "subscriptionId"=$1 AND status='PAID' AND "providerInvoiceId" IS NOT NULL LIMIT 1`, [order.subscriptionId],
  );
  if (paid.rowCount) return false;
  const externalSubscriptionId = order.externalSubscriptionId?.startsWith("checkout:") ? null : order.externalSubscriptionId;
  if (!await hasTerminalUnpaidCheckout(stripe, order.providerCheckoutId, order.id, guildId, externalSubscriptionId)) return false;

  await client.query(`UPDATE "BillingPaymentOrder" SET status='EXPIRED',"updatedAt"=NOW() WHERE id=$1 AND status IN ('CREATING','PENDING','UNCERTAIN')`, [order.id]);
  await client.query(
    `UPDATE "BillingSubscription" SET status='CANCELED',metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),'{state}','"CHECKOUT_EXPIRED"'::jsonb,true),"updatedAt"=NOW() WHERE id=$1`,
    [order.subscriptionId],
  );
  await client.query(
    `INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState")
     VALUES ('SYSTEM',$1,'STRIPE_CHECKOUT_RECONCILED','EXPIRED_WITHOUT_PAID_INVOICE',$2::jsonb)`,
    [guildId, JSON.stringify({ orderId: order.id, checkoutId: order.providerCheckoutId, subscriptionId: order.subscriptionId })],
  );
  return true;
}

export async function createStripeCheckout(guildId: string, discordUserId: string, months: number, locale: string) {
  if (!Object.hasOwn(PRICES, months)) throw new Error("invalid_duration");
  const stripe = stripeConfig();
  const baseUrl = siteBaseUrl();
  const client = await databasePool.connect();
  let orderId = "";
  let subscriptionId = 0;
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-order:${guildId}`]);
    const guild = await client.query('SELECT "guildID" FROM "Guilds" WHERE "guildID" = $1 FOR KEY SHARE', [guildId]);
    if (!guild.rowCount) throw new Error("guild_not_configured");
    if (await hasActivePremium(client, guildId)) throw new Error("active_premium");
    const candidateOrders = await client.query<{ id: string; status: string }>(
      `SELECT id,status FROM "BillingPaymentOrder" WHERE "guildId"=$1
       AND provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} AND status IN ('CREATING','PENDING','UNCERTAIN') ORDER BY "createdAt" FOR UPDATE`, [guildId],
    );
    for (const candidate of candidateOrders.rows) await reconcileExpiredStripeOrder(client, stripe, guildId, candidate.id);
    const inFlight = await client.query(
      `SELECT 1 FROM "BillingPaymentOrder" WHERE "guildId" = $1
       AND (provider <> 'STRIPE' OR environment=${stripeEnvironmentSqlLiteral()})
       AND (status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') OR "reviewState" = 'OPEN') LIMIT 1`, [guildId],
    );
    if (inFlight.rowCount) throw new Error("order_in_progress");
    const unresolved = await client.query(
      `SELECT 1 FROM "BillingSubscription" WHERE "guildId" = $1 AND provider = ANY($2::"BillingProvider"[])
       AND metadata->>'recurring' = 'true' AND status IN ('ACTIVE','PAST_DUE','EXPIRED')
       AND (provider='ASAAS' OR (provider='STRIPE' AND metadata->>'environment'=${stripeEnvironmentSqlLiteral()}))
       AND COALESCE(metadata->'cancellation'->>'status','') <> 'CONFIRMED' LIMIT 1`,
      [guildId, ["STRIPE", "ASAAS"]],
    );
    if (unresolved.rowCount) throw new Error("subscription_in_progress");
    orderId = randomUUID();
    const order = await client.query(
      `INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"expiresAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,'USD','STRIPE','CREDIT_CARD',${stripeEnvironmentSqlLiteral()},'CREATING',NOW()+INTERVAL '35 minutes',NOW()) RETURNING id`,
      [orderId, guildId, discordUserId, months, PRICES[months]],
    );
    if (!order.rowCount) throw new Error("order_creation_failed");
    const subscription = await client.query<{ id: number }>(
      `INSERT INTO "BillingSubscription" ("guildId",product,provider,status,"externalSubscriptionId","createdByDiscordUserId",metadata,"updatedAt")
       VALUES ($1,'BUNDLE','STRIPE','PAST_DUE',$2,$3,$4::jsonb,NOW()) RETURNING id`,
      [guildId, `checkout:${orderId}`, discordUserId, JSON.stringify({ recurring: true, state: "AWAITING_FIRST_PAYMENT", checkoutOrderId: orderId, environment: configuredStripeEnvironment(), durationMonths: months, amountCents: PRICES[months], currency: "USD" })],
    );
    subscriptionId = subscription.rows[0].id;
    await client.query('UPDATE "BillingPaymentOrder" SET "subscriptionId"=$2 WHERE id=$1', [orderId, subscriptionId]);
    await client.query(
      `INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState")
       VALUES ($1,$2,'STRIPE_ORDER_CREATED','SUBSCRIPTION_CHECKOUT',$3::jsonb)`,
      [discordUserId, guildId, JSON.stringify({ orderId, durationMonths: months, amountCents: PRICES[months], currency: "USD", environment: configuredStripeEnvironment() })],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }

  try {
    const planPath = `/${encodeURIComponent(locale)}/dashboard/${encodeURIComponent(guildId)}/plans`;
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      client_reference_id: orderId,
      metadata: { orderId, guildId, discordUserId, environment: configuredStripeEnvironment() },
      subscription_data: { metadata: { orderId, guildId, discordUserId, environment: configuredStripeEnvironment(), durationMonths: String(months) } },
      line_items: [{ quantity: 1, price_data: {
        currency: "usd", unit_amount: PRICES[months],
        recurring: { interval: "month", interval_count: months },
        product_data: { name: `Albion Event Bot Premium (${months} month${months === 1 ? "" : "s"})` },
      } }],
      success_url: new URL(`${planPath}?checkout=success`, baseUrl).toString(),
      cancel_url: new URL(`${planPath}?checkout=canceled`, baseUrl).toString(),
      expires_at: Math.floor(Date.now() / 1000) + 35 * 60,
    }, { idempotencyKey: `stripe-checkout:${orderId}` });
    if (!session.url) throw new Error("stripe_checkout_url_missing");
    const updated = await databasePool.query(
      `UPDATE "BillingPaymentOrder" SET status='PENDING',"providerCheckoutId"=$2,"expiresAt"=to_timestamp($3),"providerExpiresAt"=to_timestamp($3),"updatedAt"=NOW() WHERE id=$1 AND status='CREATING'`,
      [orderId, session.id, session.expires_at],
    );
    if (!updated.rowCount) throw new Error("order_state_changed");
    return { url: session.url };
  } catch (error) {
    await databasePool.query(
      `UPDATE "BillingPaymentOrder" SET status='UNCERTAIN',"updatedAt"=NOW() WHERE id=$1 AND status='CREATING'`, [orderId],
    );
    throw error;
  }
}

async function findStripeSubscription(guildId: string) {
  const result = await databasePool.query<{
    id: number; externalSubscriptionId: string | null; externalCustomerId: string | null; status: string;
    cancelAtPeriodEnd: boolean; currentPeriodEnd: Date | null; metadata: Record<string, unknown> | null;
  }>(
    `SELECT id,"externalSubscriptionId","externalCustomerId",status::text,"cancelAtPeriodEnd",
      "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd",metadata FROM "BillingSubscription"
     WHERE "guildId"=$1 AND provider='STRIPE' AND product='BUNDLE' AND metadata->>'recurring'='true'
       AND "externalSubscriptionId" NOT LIKE 'checkout:%' AND status IN ('ACTIVE','PAST_DUE','EXPIRED')
       AND metadata->>'environment'=${stripeEnvironmentSqlLiteral()}
     ORDER BY "createdAt" DESC LIMIT 1`, [guildId],
  );
  const row = result.rows[0];
  return row && row.externalSubscriptionId ? row : null;
}

export async function getStripeSubscriptionStatus(guildId: string) {
  const subscription = await findStripeSubscription(guildId);
  const cancellationConfirmed = subscription?.metadata?.cancellation &&
    typeof subscription.metadata.cancellation === "object" &&
    (subscription.metadata.cancellation as Record<string, unknown>).status === "CONFIRMED";
  return {
    canCancel: Boolean(subscription && ["ACTIVE", "PAST_DUE", "EXPIRED"].includes(subscription.status) && !subscription.cancelAtPeriodEnd && !cancellationConfirmed),
    cancelAtPeriodEnd: Boolean(subscription?.cancelAtPeriodEnd),
    cancellationConfirmed: Boolean(cancellationConfirmed),
    currentPeriodEnd: subscription?.currentPeriodEnd?.toISOString() ?? null,
  };
}

export async function cancelStripeSubscription(guildId: string, discordUserId: string) {
  const stripe = stripeConfig();
  const client = await databasePool.connect();
  let local: { id: number; externalSubscriptionId: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: Date | null; metadata: Record<string, unknown> | null };
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    const selected = await client.query<typeof local>(
      `SELECT id,"externalSubscriptionId",status::text,"cancelAtPeriodEnd","currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd",metadata
       FROM "BillingSubscription" WHERE "guildId"=$1 AND provider='STRIPE' AND product='BUNDLE'
       AND metadata->>'recurring'='true' AND "externalSubscriptionId" NOT LIKE 'checkout:%'
       AND metadata->>'environment'=${stripeEnvironmentSqlLiteral()}
       AND status IN ('ACTIVE','PAST_DUE','EXPIRED')
       ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`, [guildId],
    );
    if (!selected.rowCount || !selected.rows[0].externalSubscriptionId) throw new Error("subscription_not_found");
    local = selected.rows[0];
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }

  const remoteBefore = await stripe.subscriptions.retrieve(local.externalSubscriptionId);
  if (remoteBefore.id !== local.externalSubscriptionId || !stripeModeMatches(remoteBefore.livemode) ||
      remoteBefore.metadata.guildId !== guildId || remoteBefore.metadata.environment !== configuredStripeEnvironment() ||
      !remoteBefore.metadata.orderId) throw new Error("stripe_subscription_identity_mismatch");
  const linkedOrder = await databasePool.query(
    `SELECT 1 FROM "BillingPaymentOrder" WHERE id=$1 AND "subscriptionId"=$2 AND "guildId"=$3 AND provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} LIMIT 1`,
    [remoteBefore.metadata.orderId, local.id, guildId],
  );
  if (!linkedOrder.rowCount) throw new Error("stripe_subscription_identity_mismatch");

  // The customer may have canceled from Stripe's dashboard. A canceled
  // subscription cannot be updated again; reconcile it locally and keep the
  // already-paid entitlement through its period end.
  let remote = remoteBefore;
  let reconciledProviderState = remoteBefore.status === "canceled" || remoteBefore.cancel_at_period_end;
  if (!reconciledProviderState) {
    try {
      remote = await stripe.subscriptions.update(local.externalSubscriptionId, { cancel_at_period_end: true });
    } catch (error) {
      // A dashboard cancellation can race the retrieve/update pair. Only
      // recover when Stripe now confirms that renewal is already canceled.
      const current = await stripe.subscriptions.retrieve(local.externalSubscriptionId);
      if (current.status !== "canceled" && !current.cancel_at_period_end) throw error;
      remote = current;
      reconciledProviderState = true;
    }
  }
  if (remote.id !== local.externalSubscriptionId || !stripeModeMatches(remote.livemode) ||
      remote.metadata.guildId !== guildId || remote.metadata.environment !== configuredStripeEnvironment() ||
      (remote.status !== "canceled" && remote.cancel_at_period_end !== true)) throw new Error("stripe_cancellation_unconfirmed");
  let end = local.currentPeriodEnd;
  let cancellationConfirmed = false;
  const finalize = await databasePool.connect();
  try {
    await finalize.query("BEGIN");
    await lockGuildBilling(finalize, guildId);
    const locked = await finalize.query<{ id: number; currentPeriodEnd: Date | null; metadata: Record<string, unknown> | null }>(
      `SELECT id,"currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd",metadata FROM "BillingSubscription" WHERE id=$1 AND "guildId"=$2 AND "externalSubscriptionId"=$3 FOR UPDATE`,
      [local.id, guildId, local.externalSubscriptionId],
    );
    if (!locked.rowCount) throw new Error("subscription_state_changed");
    end = locked.rows[0].currentPeriodEnd;
    const prior = locked.rows[0].metadata ?? {};
    const priorCancellation = prior.cancellation && typeof prior.cancellation === "object"
      ? prior.cancellation as Record<string, unknown> : null;
    cancellationConfirmed = priorCancellation?.status === "CONFIRMED";
    const scheduled = remote.cancel_at_period_end === true;
    const metadata = { ...prior, cancellation: priorCancellation?.status === "CONFIRMED" ? priorCancellation : {
      status: "CONFIRMED",
      requestedAt: new Date().toISOString(),
      requestedByDiscordUserId: discordUserId,
      ...(remote.status === "canceled" ? { reason: "PROVIDER_ALREADY_CANCELED" } : {}),
    }, state: remote.status === "canceled" ? "CANCELING" : prior.state };
    await finalize.query(
      `UPDATE "BillingSubscription" SET "cancelAtPeriodEnd"=$2,metadata=$3::jsonb,"updatedAt"=NOW() WHERE id=$1`,
      [local.id, scheduled, JSON.stringify(metadata)],
    );
    if (!cancellationConfirmed) {
      const order = await finalize.query<{ id: string }>(`SELECT id FROM "BillingPaymentOrder" WHERE "subscriptionId"=$1 ORDER BY "paidAt" DESC NULLS LAST LIMIT 1`, [local.id]);
      if (order.rowCount) await finalize.query(
        `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt",reason,"actorDiscordUserId",metadata)
         VALUES ($1,'ADMIN_ACTION',NOW(),$2,$3,$4::jsonb)`,
        [order.rows[0].id, remote.status === "canceled" ? "PROVIDER_CANCELED" : reconciledProviderState ? "PROVIDER_ALREADY_SCHEDULED" : "CANCEL_AT_PERIOD_END", discordUserId,
          JSON.stringify({ provider: "STRIPE", subscriptionId: local.id, currentPeriodEnd: end?.toISOString() ?? null })],
      );
      await finalize.query(
        `INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState",metadata)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
        [discordUserId, guildId, reconciledProviderState ? "STRIPE_SUBSCRIPTION_CANCELLATION_RECONCILED" : "STRIPE_SUBSCRIPTION_CANCELLED",
          remote.status === "canceled" ? "PROVIDER_ALREADY_CANCELED" : reconciledProviderState ? "PROVIDER_ALREADY_SCHEDULED" : "CANCEL_AT_PERIOD_END",
          JSON.stringify({ subscriptionId: local.id, cancelAtPeriodEnd: scheduled, canceledAtProvider: remote.status === "canceled", currentPeriodEnd: end?.toISOString() ?? null }),
          JSON.stringify({ externalSubscriptionId: local.externalSubscriptionId })],
      );
    }
    await finalize.query("COMMIT");
  } catch (error) { await finalize.query("ROLLBACK"); throw error; } finally { finalize.release(); }
  return { cancelAtPeriodEnd: remote.cancel_at_period_end, cancellationConfirmed: true, currentPeriodEnd: end?.toISOString() ?? null };
}

type StripeHookClaim = { id: number; token: string; processed: boolean };

async function addStripeAudit(
  client: { query: typeof databasePool.query },
  input: { guildId: string | null; action: string; reason: string; afterState: Record<string, unknown>; metadata?: Record<string, unknown> },
) {
  await client.query(
    `INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState",metadata)
     VALUES ('SYSTEM',$1,$2,$3,$4::jsonb,$5::jsonb)`,
    [input.guildId, input.action, input.reason, JSON.stringify(input.afterState), JSON.stringify(input.metadata ?? {})],
  );
}

async function recordStripeWebhookReplay(hook: StripeHookClaim, event: Stripe.Event) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<{
      status: string;
      paymentOrderId: string | null;
      guildId: string | null;
      orderStatus: string | null;
    }>(
      `SELECT e.status::text,e."paymentOrderId",p."guildId",p.status::text AS "orderStatus"
       FROM "BillingWebhookEvent" e LEFT JOIN "BillingPaymentOrder" p ON p.id=e."paymentOrderId"
       WHERE e.id=$1 FOR UPDATE OF e`,
      [hook.id],
    );
    const row = result.rows[0];
    if (!row || row.status !== "PROCESSED") throw new Error("stripe_webhook_replay_state_changed");
    await addStripeAudit(client, {
      guildId: row.guildId,
      action: "STRIPE_WEBHOOK_REPLAY",
      reason: "REPLAY_IGNORED",
      afterState: {
        eventId: event.id,
        eventType: event.type,
        paymentOrderId: row.paymentOrderId,
        orderStatus: row.orderStatus,
        ignored: true,
      },
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function persistStripeEvent(event: Stripe.Event): Promise<StripeHookClaim> {
  const token = `processing:${randomUUID()}`;
  const object = event.data.object as { id?: unknown; subscription?: unknown; payment_intent?: unknown; invoice?: unknown };
  const objectId = id(object.id);
  const paymentId = id(object.payment_intent);
  const chargeId = id((object as { charge?: unknown }).charge) ?? (event.type.startsWith("charge.") ? objectId : null);
  const subscriptionId = id(object.subscription);
  const disputeStatus = event.type.startsWith("charge.dispute.") && typeof (object as { status?: unknown }).status === "string"
    ? (object as { status: string }).status : null;
  const payload = JSON.stringify({ id: event.id, type: event.type, created: event.created, objectId, paymentId, chargeId, subscriptionId, livemode: event.livemode, ...(disputeStatus ? { disputeStatus } : {}) });
  const inserted = await databasePool.query<{ id: number }>(
    `INSERT INTO "BillingWebhookEvent" (provider,"externalEventId",payload,"providerEventType","providerPaymentId","lastError")
     VALUES ('STRIPE',$1,$2::jsonb,$3,$4,$5) ON CONFLICT (provider,"externalEventId") DO NOTHING RETURNING id`,
    [event.id, payload, event.type, paymentId, token],
  );
  if (inserted.rowCount) return { id: inserted.rows[0].id, token, processed: false };
  const prior = await databasePool.query<{ id: number; status: string; lastError: string | null; payload: Record<string, unknown> }>(
    `SELECT id,status::text,"lastError",payload FROM "BillingWebhookEvent" WHERE provider='STRIPE' AND "externalEventId"=$1`, [event.id],
  );
  const row = prior.rows[0];
  if (!row) throw new Error("stripe_webhook_persistence_failed");
  if (row.payload?.type !== event.type || row.payload?.objectId !== objectId || row.payload?.paymentId !== paymentId || row.payload?.chargeId !== chargeId || row.payload?.subscriptionId !== subscriptionId) throw new Error("stripe_webhook_event_conflict");
  if (row.status === "PROCESSED") {
    const hook = { id: row.id, token, processed: true };
    await recordStripeWebhookReplay(hook, event);
    return hook;
  }
  const retry = await databasePool.query<{ id: number }>(
    `UPDATE "BillingWebhookEvent" SET status='RECEIVED',"lastError"=$2,"receivedAt"=NOW()
     WHERE id=$1 AND status <> 'PROCESSED' AND ("lastError" IS NULL OR "lastError" NOT LIKE 'processing:%' OR "receivedAt" < NOW()-INTERVAL '5 minutes') RETURNING id`,
    [row.id, token],
  );
  if (!retry.rowCount) throw new Error("stripe_webhook_processing");
  return { id: row.id, token, processed: false };
}

async function markStripeEventFailed(hook: StripeHookClaim, reason: string) {
  await databasePool.query(`UPDATE "BillingWebhookEvent" SET status='FAILED',"lastError"=$3 WHERE id=$1 AND "lastError"=$2`, [hook.id, hook.token, reason]);
}

async function attachHook(client: { query: typeof databasePool.query }, hook: StripeHookClaim, orderId: string, event: Stripe.Event) {
  const updated = await client.query(
    `UPDATE "BillingWebhookEvent" SET "paymentOrderId"=$3,"providerEventType"=$4,"providerEventAt"=to_timestamp($5),status='PROCESSED',"processedAt"=NOW(),"lastError"=NULL WHERE id=$1 AND "lastError"=$2`,
    [hook.id, hook.token, orderId, event.type, event.created],
  );
  if (!updated.rowCount) throw new Error("stripe_webhook_claim_lost");
}

async function addWebhookTimeline(client: { query: typeof databasePool.query }, orderId: string, hook: StripeHookClaim, event: Stripe.Event, fromStatus: string | null, toStatus: string | null, reason: string, metadata: Record<string, unknown> = {}) {
  await client.query(
    `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt","fromStatus","toStatus","providerEventType",reason,"actorDiscordUserId","webhookEventId",metadata)
     VALUES ($1,'WEBHOOK',to_timestamp($2),$3,$4,$5,$6,'SYSTEM',$7,$8::jsonb)`,
    [orderId, event.created, fromStatus, toStatus, event.type, reason, hook.id, JSON.stringify(metadata)],
  );
}

async function reconcileProcessedDisputeEvent(hook: StripeHookClaim, event: Stripe.Event) {
  const dispute = event.data.object as Stripe.Dispute;
  if (typeof dispute.id !== "string" || typeof dispute.status !== "string") return;
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<{ provider: string; status: string; externalEventId: string; providerEventType: string | null; payload: Record<string, unknown> | null }>(
      `SELECT provider,status::text,"externalEventId","providerEventType",payload
       FROM "BillingWebhookEvent" WHERE id=$1 FOR UPDATE`,
      [hook.id],
    );
    const row = result.rows[0];
    if (!row || row.provider !== "STRIPE" || row.status !== "PROCESSED" || row.externalEventId !== event.id ||
        row.providerEventType !== event.type || row.payload?.id !== event.id || row.payload?.type !== event.type ||
        row.payload?.objectId !== dispute.id) {
      throw new Error("stripe_webhook_event_conflict");
    }

    const storedStatus = row.payload.disputeStatus;
    if (storedStatus != null && storedStatus !== dispute.status) throw new Error("stripe_webhook_event_conflict");
    // Keep the payment timeline strictly append-only. The webhook ledger already
    // owns this event's sanitized identity, so a verified replay may fill its
    // previously-missing dispute outcome without rewriting historical evidence.
    const updated = await client.query(
      `UPDATE "BillingWebhookEvent"
       SET payload=COALESCE(payload,'{}'::jsonb)||$2::jsonb
       WHERE id=$1 AND provider='STRIPE' AND status='PROCESSED'
         AND "externalEventId"=$3 AND "providerEventType"=$4
         AND payload->>'objectId'=$5
         AND (payload->>'disputeStatus' IS NULL OR payload->>'disputeStatus'=$6)`,
      [hook.id, JSON.stringify({ disputeId: dispute.id, disputeStatus: dispute.status, disputeEvidenceSource: "STRIPE_SIGNED_WEBHOOK" }), event.id, event.type, dispute.id, dispute.status],
    );
    if (!updated.rowCount) throw new Error("stripe_webhook_event_conflict");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function markReview(client: { query: typeof databasePool.query }, order: { id: string; guildId: string; status: string; reviewState: string | null; reviewReason: string | null; subscriptionId: number | null }, hook: StripeHookClaim, event: Stripe.Event, reason: string, meta: Record<string, unknown>) {
  if (!PAYMENT_REVIEW_REASONS.has(reason)) throw new Error("invalid_payment_review_reason");
  const changed = !(order.reviewState === "OPEN" && order.reviewReason === "REFUND_OR_DISPUTE");
  await client.query(
    `UPDATE "BillingPaymentOrder" SET "reviewState"='OPEN',
      "reviewReason"=CASE WHEN $2 THEN $3::"BillingPaymentReviewReason" ELSE "reviewReason" END,
      "reviewNotes"=COALESCE("reviewNotes",$4::text),"updatedAt"=NOW() WHERE id=$1`, [order.id, changed, reason, reason],
  );
  await attachHook(client, hook, order.id, event);
  await addWebhookTimeline(client, order.id, hook, event, order.status, order.status, reason, meta);
  await client.query(
    `INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState",metadata)
     VALUES ('SYSTEM',$1,'STRIPE_PAYMENT_REQUIRES_REVIEW',$2,$3::jsonb,$4::jsonb)`,
    [order.guildId, reason, JSON.stringify({ orderId: order.id, reviewState: "OPEN" }), JSON.stringify(meta)],
  );
}

type StripeRefundSnapshot = {
  id: string;
  charge: string | null;
  payment_intent: string | null;
  amount: number;
  currency: string;
  status: string | null;
  reason: string | null;
};

function localRefundStatus(status: string | null): "PROCESSING" | "DONE" | "FAILED" {
  if (status === "succeeded") return "DONE";
  if (status === "pending" || status === "requires_action") return "PROCESSING";
  if (status === "failed" || status === "canceled") return "FAILED";
  throw new Error("stripe_refund_status_unsupported");
}

async function persistStripeRefunds(
  client: { query: typeof databasePool.query },
  order: { id: string; guildId: string; amountCents: number; currency: string; status: string },
  refunds: StripeRefundSnapshot[],
  event: Stripe.Event,
  paymentIntentId: string,
  chargeId: string,
) {
  const seen = new Set<string>();
  let anyChanged = false;
  for (const refund of refunds) {
    if (!refund.id || seen.has(refund.id) || refund.charge !== chargeId || refund.payment_intent && refund.payment_intent !== paymentIntentId) {
      throw new Error("stripe_refund_identity_mismatch");
    }
    seen.add(refund.id);
    if (!Number.isSafeInteger(refund.amount) || refund.amount <= 0 || refund.currency.toUpperCase() !== order.currency.toUpperCase()) {
      throw new Error("stripe_refund_amount_or_currency_mismatch");
    }
    const status = localRefundStatus(refund.status);
    const key = `stripe-refund:${refund.id}`;
    let refundChanged = false;
    const prior = await client.query<{ id: number; paymentOrderId: string; amountCents: number; currency: string; status: string }>(
      `SELECT id,"paymentOrderId","amountCents",currency,status::text FROM "BillingPaymentRefund"
       WHERE "providerRefundId"=$1 OR "idempotencyKey"=$2 FOR UPDATE`, [refund.id, key],
    );
    let localId: number;
    if (prior.rowCount) {
      const existing = prior.rows[0];
      if (existing.paymentOrderId !== order.id || existing.amountCents !== refund.amount || existing.currency.toUpperCase() !== refund.currency.toUpperCase()) {
        throw new Error("stripe_refund_local_identity_mismatch");
      }
      localId = existing.id;
      if (existing.status !== status) {
        refundChanged = true;
        await client.query(
          `UPDATE "BillingPaymentRefund" SET status=$2::"BillingPaymentRefundStatus",reason=$3,
           "providerPaymentId"=$4,"processedAt"=COALESCE("processedAt",NOW()),
           "completedAt"=CASE WHEN $2='DONE' THEN COALESCE("completedAt",NOW()) ELSE NULL END,
           "failedAt"=CASE WHEN $2='FAILED' THEN COALESCE("failedAt",NOW()) ELSE NULL END,
           "updatedAt"=NOW() WHERE id=$1`,
          [localId, status, refund.reason ?? (refund.status === "canceled" ? "STRIPE_REFUND_CANCELED" : null), paymentIntentId],
        );
      }
    } else {
      const inserted = await client.query<{ id: number }>(
        `INSERT INTO "BillingPaymentRefund" ("paymentOrderId","idempotencyKey","amountCents",currency,status,"providerRefundId","providerPaymentId",reason,"requestedAt","processedAt","completedAt","failedAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5::"BillingPaymentRefundStatus",$6,$7,$8,to_timestamp($9),NOW(),
         CASE WHEN $5='DONE' THEN NOW() END,CASE WHEN $5='FAILED' THEN NOW() END,NOW())
         ON CONFLICT ("providerRefundId") DO NOTHING RETURNING id`,
        [order.id, key, refund.amount, refund.currency.toUpperCase(), status, refund.id, paymentIntentId,
          refund.reason ?? (refund.status === "canceled" ? "STRIPE_REFUND_CANCELED" : null), event.created],
      );
      if (!inserted.rowCount) throw new Error("stripe_refund_insert_conflict");
      localId = inserted.rows[0].id;
      refundChanged = true;
    }
    const total = await client.query<{ cents: string }>(
      `SELECT COALESCE(SUM("amountCents"),0)::text AS cents FROM "BillingPaymentRefund"
       WHERE "paymentOrderId"=$1 AND upper(currency)=upper($2) AND status IN ('DONE','PROCESSING')`, [order.id, order.currency],
    );
    if (BigInt(total.rows[0]?.cents ?? "0") > BigInt(order.amountCents)) throw new Error("stripe_refund_total_exceeds_order");
    if (refundChanged) {
      anyChanged = true;
      await client.query(
        `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt",reason,"actorDiscordUserId","webhookEventId","refundId",metadata)
         VALUES ($1,'REFUND',to_timestamp($2),$3,'SYSTEM',NULL,$4,$5::jsonb)`,
        [order.id, event.created, `STRIPE_REFUND_${status}`, localId, JSON.stringify({ providerRefundId: refund.id, amountCents: refund.amount, currency: refund.currency.toUpperCase(), status: refund.status, chargeId, paymentIntentId, eventId: event.id, eventType: event.type })],
      );
      await addStripeAudit(client, {
        guildId: order.guildId,
        action: "STRIPE_REFUND_UPDATED",
        reason: `REFUND_${status}`,
        afterState: { orderId: order.id, refundId: localId, providerRefundId: refund.id, amountCents: refund.amount, currency: refund.currency.toUpperCase(), status },
        metadata: { eventId: event.id, eventType: event.type, chargeId, paymentIntentId },
      });
    }
  }
  return anyChanged;
}

async function correlateStripeRefund(chargeSnapshot: Stripe.Charge, hook: StripeHookClaim, event: Stripe.Event, isChargeRefundedEvent: boolean, alreadyProcessed = false) {
  const stripe = stripeConfig();
  if (!stripeModeMatches(chargeSnapshot.livemode)) throw new Error("stripe_charge_environment_mismatch");
  let charge = await stripe.charges.retrieve(chargeSnapshot.id);
  const chargeId = charge.id;
  const paymentIntentId = id(charge.payment_intent);
  const invoiceId = id((charge as unknown as { invoice?: unknown }).invoice);
  if (!stripeModeMatches(charge.livemode) || !paymentIntentId || id(chargeSnapshot.payment_intent) !== paymentIntentId) throw new Error("stripe_refund_charge_identity_mismatch");
  const match = await databasePool.query<{ id: string; guildId: string; status: string; reviewState: string | null; reviewReason: string | null; subscriptionId: number | null; amountCents: number; currency: string; providerPaymentId: string | null }>(
    `SELECT id,"guildId",status,"reviewState","reviewReason","subscriptionId","amountCents",currency,"providerPaymentId"
     FROM "BillingPaymentOrder" WHERE provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()}
     AND (($1::text IS NOT NULL AND "providerInvoiceId"=$1) OR "providerPaymentId"=$2)
     ORDER BY "paidAt" DESC NULLS LAST LIMIT 1`, [invoiceId, paymentIntentId],
  );
  if (!match.rowCount) throw new Error("stripe_charge_refund_unmatched");
  if (match.rows[0].providerPaymentId && match.rows[0].providerPaymentId !== paymentIntentId) throw new Error("stripe_refund_payment_mismatch");
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, match.rows[0].guildId);
    // Retrieve the authoritative state while holding the guild lock. Otherwise
    // concurrent deliveries can commit an older refund snapshot last.
    charge = await stripe.charges.retrieve(chargeId);
    if (!stripeModeMatches(charge.livemode) || id(charge.payment_intent) !== paymentIntentId) throw new Error("stripe_refund_charge_identity_mismatch");
    const page = await stripe.refunds.list({ charge: chargeId, limit: 100 });
    if (page.has_more) throw new Error("stripe_refund_history_incomplete");
    const refunds = page.data.map((refund) => ({
      id: refund.id, charge: id(refund.charge), payment_intent: id(refund.payment_intent),
      amount: refund.amount, currency: refund.currency, status: refund.status, reason: refund.reason,
    } satisfies StripeRefundSnapshot));
    const selected = await client.query<typeof match.rows[0]>(
      `SELECT id,"guildId",status,"reviewState","reviewReason","subscriptionId","amountCents",currency,"providerPaymentId"
       FROM "BillingPaymentOrder" WHERE id=$1 AND provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} FOR UPDATE`, [match.rows[0].id],
    );
    const order = selected.rows[0];
    if (!order || !order.providerPaymentId || order.providerPaymentId !== paymentIntentId || !order.subscriptionId) throw new Error("stripe_refund_order_mismatch");
    if (order.status !== "PAID" && order.status !== "PARTIALLY_REFUNDED" && order.status !== "REFUNDED") throw new Error("stripe_refund_order_not_paid");
    const currency = typeof charge.currency === "string" ? charge.currency.toUpperCase() : "";
    if (currency !== order.currency.toUpperCase() || !Number.isSafeInteger(charge.amount) || charge.amount !== order.amountCents) throw new Error("stripe_refund_charge_amount_mismatch");
    const refundsChanged = await persistStripeRefunds(client, order, refunds, event, paymentIntentId, chargeId);
    const succeededCents = refunds.filter((refund) => refund.status === "succeeded").reduce((sum, refund) => sum + refund.amount, 0);
    const reportedCents = amount(charge.amount_refunded);
    const evidenceMismatch = isChargeRefundedEvent && (reportedCents === null || succeededCents !== reportedCents || charge.refunded !== (reportedCents === charge.amount));
    const safeMeta = { invoiceId, paymentIntentId, chargeId, eventType: event.type, refundCount: refunds.length,
      completedRefundCents: succeededCents, stripeReportedRefundCents: reportedCents, reconciliationMismatch: evidenceMismatch };
    if (!alreadyProcessed) await markReview(client, order, hook, event, "REFUND_OR_DISPUTE", safeMeta);
    else if (refundsChanged) {
      await addStripeAudit(client, {
        guildId: order.guildId,
        action: "STRIPE_REFUND_RECONCILED_ON_REPLAY",
        reason: "MISSING_REFUND_RECORD_REPAIRED",
        afterState: { orderId: order.id, chargeId, paymentIntentId, completedRefundCents: succeededCents },
        metadata: { eventId: event.id, eventType: event.type },
      });
    }
    if (evidenceMismatch || refunds.length === 0) {
      await addStripeAudit(client, {
        guildId: order.guildId, action: "STRIPE_REFUND_REQUIRES_REVIEW", reason: evidenceMismatch ? "REFUND_AMOUNT_MISMATCH" : "REFUND_DETAILS_MISSING",
        afterState: { orderId: order.id, chargeId, paymentIntentId, stripeReportedRefundCents: reportedCents, completedRefundCents: succeededCents },
        metadata: { eventId: event.id, eventType: event.type },
      });
    }
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function getStripeSubscription(idValue: string) {
  const subscription = await stripeConfig().subscriptions.retrieve(idValue);
  if (subscription.id !== idValue || !stripeModeMatches(subscription.livemode)) throw new Error("stripe_subscription_identity_mismatch");
  return subscription;
}

async function syncSubscription(snapshot: Stripe.Subscription, hook: StripeHookClaim, event: Stripe.Event) {
  const sid = snapshot.id;
  if (!sid) throw new Error("stripe_subscription_metadata_invalid");
  const subscription = await getStripeSubscription(sid);
  const orderId = typeof subscription.metadata.orderId === "string" ? subscription.metadata.orderId : null;
  const guildId = typeof subscription.metadata.guildId === "string" ? subscription.metadata.guildId : null;
  if (!sid || !guildId || subscription.metadata.environment !== configuredStripeEnvironment() || !orderId) throw new Error("stripe_subscription_metadata_invalid");
  const identity = await databasePool.query<{ id: number; guildId: string }>(
    `SELECT s.id,s."guildId" FROM "BillingSubscription" s JOIN "BillingPaymentOrder" p ON p.id=$2 AND p."subscriptionId"=s.id
     WHERE s.provider='STRIPE' AND p.provider='STRIPE'
       AND s.metadata->>'environment'=${stripeEnvironmentSqlLiteral()} AND p.environment=${stripeEnvironmentSqlLiteral()}
       AND s."externalSubscriptionId" IN ($1,$3) AND s."guildId"=$4 AND p."guildId"=$4`, [sid, orderId, `checkout:${orderId}`, guildId],
  );
  if (!identity.rowCount) throw new Error("stripe_subscription_unmatched");
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    const local = await client.query<{ id: number; status: string; currentPeriodEnd: Date | null; metadata: Record<string, unknown> | null }>(`SELECT id,status::text,"currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd",metadata FROM "BillingSubscription" WHERE id=$1 AND "guildId"=$2 FOR UPDATE`, [identity.rows[0].id, guildId]);
    if (!local.rowCount) throw new Error("stripe_subscription_unmatched");
    const prior = local.rows[0].metadata ?? {};
    const lastEventCreated = Number(prior.stripeLifecycleEventCreated) || 0;
    if (event.created < lastEventCreated) {
      const order = await client.query<{ id: string }>(`SELECT id FROM "BillingPaymentOrder" WHERE id=$1`, [orderId]);
      if (order.rowCount) {
        await attachHook(client, hook, orderId, event);
        await addWebhookTimeline(client, orderId, hook, event, local.rows[0].status, local.rows[0].status, "STALE_SUBSCRIPTION_LIFECYCLE", { subscriptionId: sid, eventCreated: event.created });
      } else await finishUnmatchedHook(client, hook, event, "SUBSCRIPTION_ORDER_MISSING");
      await client.query("COMMIT");
      return;
    }
    const hasPaidInvoice = await client.query(`SELECT 1 FROM "BillingPaymentOrder" WHERE "subscriptionId"=$1 AND status='PAID' AND "providerInvoiceId" IS NOT NULL LIMIT 1`, [identity.rows[0].id]);
    const terminalUnpaidCheckout = !hasPaidInvoice.rowCount && ["canceled", "incomplete_expired"].includes(subscription.status)
      ? await reconcileExpiredStripeOrder(client, stripeConfig(), guildId, orderId)
      : false;
    const periodUnexpired = Boolean(hasPaidInvoice.rowCount && ["ACTIVE", "TRIALING"].includes(local.rows[0].status)
      && local.rows[0].currentPeriodEnd && paidAccessEnd(local.rows[0].currentPeriodEnd).getTime() > Date.now());
    const effectiveStatus = !hasPaidInvoice.rowCount ? subscription.status === "canceled" || subscription.status === "incomplete_expired" ? "CANCELED" : "PAST_DUE"
      : periodUnexpired ? (local.rows[0].status === "TRIALING" ? "TRIALING" : "ACTIVE")
      : subscription.status === "canceled" ? "CANCELED" : "EXPIRED";
    const cancellation = subscription.cancel_at_period_end || subscription.status === "canceled"
      ? { status: "CONFIRMED", requestedAt: new Date().toISOString(), reason: "PROVIDER_SUBSCRIPTION_LIFECYCLE" }
      : null;
    const metadata = { ...prior, cancellation, stripeLifecycleEventCreated: event.created, recurring: true, state: terminalUnpaidCheckout ? "CHECKOUT_EXPIRED" : !hasPaidInvoice.rowCount ? "AWAITING_FIRST_PAYMENT" : periodUnexpired ? (subscription.status === "canceled" ? "CANCELING" : "ACTIVE") : subscription.status === "canceled" ? "CANCELED" : "EXPIRED", environment: configuredStripeEnvironment(), durationMonths: Number(subscription.metadata.durationMonths) || prior.durationMonths };
    await client.query(
      `UPDATE "BillingSubscription" SET "externalSubscriptionId"=$2,"externalCustomerId"=$3,status=$4::"BillingSubscriptionStatus",
       "cancelAtPeriodEnd"=$5,metadata=$6::jsonb,"updatedAt"=NOW() WHERE id=$1`,
      [identity.rows[0].id, sid, id(subscription.customer), effectiveStatus, subscription.cancel_at_period_end, JSON.stringify(metadata)],
    );
    const order = await client.query<{ id: string; status: string }>(`SELECT id,status FROM "BillingPaymentOrder" WHERE id=$1`, [orderId]);
    if (order.rowCount) {
      await attachHook(client, hook, orderId, event);
      await addWebhookTimeline(client, orderId, hook, event, null, effectiveStatus, "SUBSCRIPTION_LIFECYCLE", { subscriptionId: sid, cancelAtPeriodEnd: subscription.cancel_at_period_end });
    } else await finishUnmatchedHook(client, hook, event, "SUBSCRIPTION_ORDER_MISSING");
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function finishUnmatchedHook(client: { query: typeof databasePool.query }, hook: StripeHookClaim, event: Stripe.Event, reason: string, meta: Record<string, unknown> = {}) {
  const changed = await client.query(`UPDATE "BillingWebhookEvent" SET "providerEventType"=$3,"providerEventAt"=to_timestamp($4),status='PROCESSED',"processedAt"=NOW(),"lastError"=NULL WHERE id=$1 AND "lastError"=$2`, [hook.id, hook.token, event.type, event.created]);
  if (!changed.rowCount) throw new Error("stripe_webhook_claim_lost");
  await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId",action,reason,"afterState") VALUES ('SYSTEM','STRIPE_UNMATCHED_EVENT',$1,$2::jsonb)`, [reason, JSON.stringify({ eventId: event.id, eventType: event.type, metadata: meta })]);
}

async function correlateInvoice(invoice: Stripe.Invoice, hook: StripeHookClaim, event: Stripe.Event) {
  const subscriptionId = id((invoice as unknown as { subscription?: unknown }).subscription)
    ?? id((invoice as unknown as { parent?: { subscription_details?: { subscription?: unknown } } }).parent?.subscription_details?.subscription);
  if (!subscriptionId) throw new Error("stripe_invoice_without_subscription");
  const subscription = await getStripeSubscription(subscriptionId);
  const orderId = typeof subscription.metadata.orderId === "string" ? subscription.metadata.orderId : null;
  const guildId = typeof subscription.metadata.guildId === "string" ? subscription.metadata.guildId : null;
  const months = Number(subscription.metadata.durationMonths);
  if (!orderId || !guildId || subscription.metadata.environment !== configuredStripeEnvironment() || !Object.hasOwn(PRICES, months)) {
    throw new Error("stripe_invoice_identity_unmatched");
  }
  if (!invoice.id || !stripeModeMatches(invoice.livemode) || !stripeModeMatches(subscription.livemode)) throw new Error("stripe_invoice_environment_mismatch");

  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    const selected = await client.query<{
      id: string; guildId: string; discordUserId: string; durationMonths: number; amountCents: number; currency: string;
      provider: string; environment: string; status: string; subscriptionId: number | null; providerInvoiceId: string | null;
      providerPaymentId: string | null; reviewState: string | null; reviewReason: string | null;
    }>(
      `SELECT id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,environment,status,"subscriptionId","providerInvoiceId","providerPaymentId","reviewState","reviewReason"
       FROM "BillingPaymentOrder" WHERE id=$1 AND provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} AND "guildId"=$2 FOR UPDATE`, [orderId, guildId],
    );
    const initial = selected.rows[0];
    if (!initial || !initial.subscriptionId) throw new Error("stripe_invoice_order_unmatched");
    const localSubscription = await client.query<{ id: number; externalCustomerId: string | null; currentPeriodStart: Date | null; metadata: Record<string, unknown> | null }>(
      `SELECT id,"externalCustomerId","currentPeriodStart" AT TIME ZONE 'UTC' AS "currentPeriodStart",metadata FROM "BillingSubscription" WHERE id=$1 AND "guildId"=$2 AND provider='STRIPE' AND metadata->>'environment'=${stripeEnvironmentSqlLiteral()} AND "externalSubscriptionId" IN ($3,$4) FOR UPDATE`,
      [initial.subscriptionId, guildId, subscriptionId, `checkout:${orderId}`],
    );
    if (!localSubscription.rowCount) throw new Error("stripe_invoice_subscription_mismatch");
    if (localSubscription.rows[0].externalCustomerId && id(invoice.customer) !== localSubscription.rows[0].externalCustomerId) throw new Error("stripe_invoice_customer_mismatch");
    const [paymentIntent, period] = await Promise.all([invoicePaymentIntent(invoice.id), paidInvoicePeriod(invoice.id, subscriptionId)]);
    const stripeRisk = paymentIntent ? await stripePaymentRisk(stripeConfig(), paymentIntent) : { chargeIds: [], hasRisk: false };
    const priorFinancialRisk = stripeRisk.hasRisk || Boolean(paymentIntent && await hasPendingFinancialRisk(client, paymentIntent, stripeRisk.chargeIds));
    const paymentIntentCollision = paymentIntent ? await client.query<{ id: string }>(
      `SELECT id FROM "BillingPaymentOrder" WHERE "providerPaymentId"=$1
       AND NOT (id=$2 AND "providerInvoiceId" IS NULL)
       AND NOT ("providerInvoiceId" IS NOT DISTINCT FROM $3 AND "subscriptionId" IS NOT DISTINCT FROM $4)
       LIMIT 1`, [paymentIntent, orderId, invoice.id, initial.subscriptionId],
    ) : { rowCount: 0, rows: [] };
    const invoiceAmount = amount(invoice.amount_paid);
    const invoiceCurrency = typeof invoice.currency === "string" ? invoice.currency.toUpperCase() : "";
    const subscriptionItems = subscription.items.data;
    const price = subscriptionItems.length === 1 ? subscriptionItems[0].price : null;
    const expectedIntervalCount = months;
    const priceValid = Boolean(price && price.currency.toUpperCase() === "USD" && price.unit_amount === PRICES[months]
      && price.recurring?.interval === "month" && price.recurring.interval_count === expectedIntervalCount && subscriptionItems[0].quantity === 1);
    // The initial order owns only one invoice even when that payment needs review.
    const isInitialPayment = !initial.providerInvoiceId;
    const identityValid = initial.guildId === guildId && initial.durationMonths === months && initial.amountCents === PRICES[months]
      && localSubscription.rows[0].metadata?.environment === configuredStripeEnvironment() && Number(localSubscription.rows[0].metadata?.durationMonths) === months && priceValid;
    const amountValid = invoiceAmount === PRICES[months] && invoiceCurrency === "USD";
    const orderExpired = initial.status === "EXPIRED" || initial.status === "CANCELED";
    const hasExistingInvoice = initial.providerInvoiceId === invoice.id;
    const openSubscriptionReview = await client.query(
      `SELECT 1 FROM "BillingPaymentOrder" WHERE "subscriptionId"=$1 AND "reviewState"='OPEN' LIMIT 1`,
      [initial.subscriptionId],
    );
    let reviewReason: string | null = null;
    if (priorFinancialRisk) reviewReason = "REFUND_OR_DISPUTE";
    else if (!identityValid) reviewReason = "PAYMENT_MISMATCH";
    else if (!amountValid) reviewReason = "AMOUNT_MISMATCH";
    else if (!paymentIntent) reviewReason = "UNMATCHED_PAYMENT";
    else if (paymentIntentCollision.rowCount) reviewReason = "DUPLICATE_PAYMENT";
    else if (orderExpired) reviewReason = "PAID_AFTER_EXPIRY";
    else if (initial.reviewState === "OPEN") reviewReason = initial.reviewReason ?? "MANUAL_REVIEW";
    else if (openSubscriptionReview.rowCount) reviewReason = "MANUAL_REVIEW";
    else if (isInitialPayment && !hasExistingInvoice && await hasActivePremium(client, guildId)) reviewReason = "ACTIVE_PREMIUM";

    if (initial.providerInvoiceId === invoice.id) {
      if (priorFinancialRisk) await markReview(client, { ...initial, subscriptionId: initial.subscriptionId }, hook, event, "REFUND_OR_DISPUTE", { invoiceId: invoice.id, priorFinancialRisk: true });
      else {
        await attachHook(client, hook, initial.id, event);
        await addWebhookTimeline(client, initial.id, hook, event, initial.status, initial.status, "INVOICE_PAID_REPLAY", { invoiceId: invoice.id });
      }
      await addStripeAudit(client, {
        guildId,
        action: "STRIPE_WEBHOOK_REPLAY",
        reason: priorFinancialRisk ? "INVOICE_ALREADY_PROCESSED_REVIEW" : "INVOICE_ALREADY_PROCESSED",
        afterState: { eventId: event.id, eventType: event.type, orderId: initial.id, invoiceId: invoice.id, ignored: !priorFinancialRisk },
      });
      await client.query("COMMIT"); return;
    }

    let targetOrderId = initial.id;
    if (!isInitialPayment) {
      const existingRenewal = await client.query<{ id: string; status: string; reviewState: string | null; reviewReason: string | null; subscriptionId: number | null }>(
        `SELECT id,status,"reviewState","reviewReason","subscriptionId" FROM "BillingPaymentOrder" WHERE provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} AND "providerInvoiceId"=$1 FOR UPDATE`, [invoice.id],
      );
      if (existingRenewal.rowCount) {
        const renewal = existingRenewal.rows[0];
        if (renewal.subscriptionId !== initial.subscriptionId) throw new Error("stripe_invoice_subscription_mismatch");
        if (reviewReason) await markReview(client, { ...renewal, guildId, status: renewal.status }, hook, event, reviewReason, { invoiceId: invoice.id, amountCents: invoiceAmount, currency: invoiceCurrency, priorFinancialRisk });
        else { await attachHook(client, hook, renewal.id, event); await addWebhookTimeline(client, renewal.id, hook, event, renewal.status, "PAID", "INVOICE_PAID_REPLAY", { invoiceId: invoice.id }); }
        await addStripeAudit(client, {
          guildId,
          action: "STRIPE_WEBHOOK_REPLAY",
          reason: reviewReason ? "INVOICE_ALREADY_PROCESSED_REVIEW" : "INVOICE_ALREADY_PROCESSED",
          afterState: { eventId: event.id, eventType: event.type, orderId: renewal.id, invoiceId: invoice.id, ignored: !reviewReason },
        });
        await client.query("COMMIT"); return;
      }
      targetOrderId = randomUUID();
      await client.query(
        `INSERT INTO "BillingPaymentOrder" (id,"guildId","discordUserId","durationMonths","amountCents",currency,provider,"paymentMethod",environment,status,"subscriptionId","providerInvoiceId","providerPaymentId","paidAt","expiresAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,'STRIPE','CREDIT_CARD',${stripeEnvironmentSqlLiteral()},'PAID',$7,$8,$9,NOW(),NOW(),NOW())`,
        [targetOrderId, guildId, initial.discordUserId, months, invoiceAmount ?? 0, invoiceCurrency || "USD", initial.subscriptionId, invoice.id, paymentIntentCollision.rowCount ? null : paymentIntent],
      );
      await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState",metadata) VALUES ('SYSTEM',$1,'STRIPE_RENEWAL_ORDER_CREATED','INVOICE_PAID',$2::jsonb,$3::jsonb)`, [guildId, JSON.stringify({ orderId: targetOrderId, subscriptionId: initial.subscriptionId, invoiceId: invoice.id }), JSON.stringify({ amountCents: invoiceAmount, currency: invoiceCurrency })]);
    } else {
      if (initial.providerInvoiceId && initial.providerInvoiceId !== invoice.id) reviewReason = "DUPLICATE_PAYMENT";
      await client.query(
        `UPDATE "BillingPaymentOrder" SET status='PAID',"providerInvoiceId"=COALESCE("providerInvoiceId",$2),"providerPaymentId"=COALESCE("providerPaymentId",$3),"paidAt"=COALESCE("paidAt",NOW()),"updatedAt"=NOW() WHERE id=$1`,
        [initial.id, invoice.id, paymentIntentCollision.rowCount ? null : paymentIntent],
      );
    }
    const orderRow = { ...initial, id: targetOrderId, status: "PAID", reviewState: initial.reviewState, reviewReason: initial.reviewReason };
    if (reviewReason) {
      await markReview(client, orderRow, hook, event, reviewReason, { invoiceId: invoice.id, amountCents: invoiceAmount, currency: invoiceCurrency, priorFinancialRisk });
    } else {
      const finalRisk = paymentIntent ? await stripePaymentRisk(stripeConfig(), paymentIntent) : { chargeIds: [], hasRisk: false };
      const riskArrivedDuringProcessing = paymentIntent && await hasPendingFinancialRisk(client, paymentIntent, finalRisk.chargeIds);
      if (finalRisk.hasRisk || riskArrivedDuringProcessing) {
        reviewReason = "REFUND_OR_DISPUTE";
        await markReview(client, orderRow, hook, event, reviewReason, {
          invoiceId: invoice.id, amountCents: invoiceAmount, currency: invoiceCurrency,
          priorFinancialRisk: true, finalRiskCheck: true,
        });
      } else {
        const priorPeriodStart = localSubscription.rows[0].currentPeriodStart?.getTime() ?? 0;
        const periodIsNewer = period.start * 1000 > priorPeriodStart;
        await client.query(
          `UPDATE "BillingSubscription" SET "externalSubscriptionId"=$2,"externalCustomerId"=$3,
           status=CASE WHEN $4 THEN 'ACTIVE'::"BillingSubscriptionStatus" ELSE status END,
           "currentPeriodStart"=CASE WHEN $4 THEN to_timestamp($5) AT TIME ZONE 'UTC' ELSE "currentPeriodStart" END,
           "currentPeriodEnd"=CASE WHEN $4 THEN to_timestamp($6) AT TIME ZONE 'UTC' ELSE "currentPeriodEnd" END,
           metadata=jsonb_set(jsonb_set(COALESCE(metadata,'{}'::jsonb),'{firstInvoiceId}',to_jsonb(COALESCE(metadata->>'firstInvoiceId',$7::text)),true),'{state}','"ACTIVE"'::jsonb,true),"updatedAt"=NOW() WHERE id=$1`,
          [initial.subscriptionId, subscriptionId, id(invoice.customer), periodIsNewer && period.end * 1000 > Date.now(), period.start, period.end, invoice.id],
        );
        if (periodIsNewer && period.end * 1000 > Date.now()) await client.query(
          `UPDATE "GuildEntitlement" SET active=true,"validUntil"=to_timestamp($3) AT TIME ZONE 'UTC',"updatedAt"=NOW() WHERE "subscriptionId"=$1 AND "guildId"=$2`,
          [initial.subscriptionId, guildId, period.end],
        );
        await attachHook(client, hook, targetOrderId, event);
        await addWebhookTimeline(client, targetOrderId, hook, event, initial.status, "PAID", isInitialPayment ? "INITIAL_INVOICE_PAID" : "RENEWAL_INVOICE_PAID", { invoiceId: invoice.id, amountCents: invoiceAmount, currency: invoiceCurrency });
      }
    }
    await addStripeAudit(client, {
      guildId,
      action: "STRIPE_PAYMENT_CONFIRMED",
      reason: isInitialPayment ? "INITIAL_INVOICE_PAID" : "RENEWAL_INVOICE_PAID",
      afterState: {
        orderId: targetOrderId,
        invoiceId: invoice.id,
        eventId: event.id,
        status: "PAID",
        reviewState: reviewReason ? "OPEN" : null,
        reviewReason,
      },
      metadata: { amountCents: invoiceAmount, currency: invoiceCurrency },
    });
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function handleInvoicePaymentPaid(payment: Stripe.InvoicePayment, hook: StripeHookClaim, event: Stripe.Event) {
  const invoiceId = id(payment.invoice);
  if (!invoiceId || !stripeModeMatches(payment.livemode) || payment.status !== "paid") throw new Error("stripe_invoice_payment_unmatched");
  const invoice = await stripeConfig().invoices.retrieve(invoiceId);
  if (invoice.status !== "paid" || !stripeModeMatches(invoice.livemode)) throw new Error("stripe_invoice_payment_invoice_unpaid");
  await correlateInvoice(invoice, hook, event);
}

async function handlePaymentFailed(invoice: Stripe.Invoice, hook: StripeHookClaim, event: Stripe.Event) {
  const subscriptionId = id((invoice as unknown as { subscription?: unknown }).subscription) ?? id((invoice as unknown as { parent?: { subscription_details?: { subscription?: unknown } } }).parent?.subscription_details?.subscription);
  if (!subscriptionId) throw new Error("stripe_invoice_failure_without_subscription");
  const linked = await databasePool.query<{ id: number; guildId: string; orderId: string; status: string }>(
    `SELECT s.id,s."guildId",p.id AS "orderId",s.status::text AS status FROM "BillingSubscription" s JOIN "BillingPaymentOrder" p ON p."subscriptionId"=s.id
     WHERE s.provider='STRIPE' AND s.metadata->>'environment'=${stripeEnvironmentSqlLiteral()} AND s."externalSubscriptionId"=$1 ORDER BY p."paidAt" DESC NULLS LAST LIMIT 1`, [subscriptionId],
  );
  if (!linked.rowCount) throw new Error("stripe_invoice_failure_unmatched");
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN"); await lockGuildBilling(client, linked.rows[0].guildId);
    await attachHook(client, hook, linked.rows[0].orderId, event);
    await addWebhookTimeline(client, linked.rows[0].orderId, hook, event, linked.rows[0].status, linked.rows[0].status, "INVOICE_PAYMENT_FAILED_ACCESS_PRESERVED", { invoiceId: invoice.id });
    await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"afterState") VALUES ('SYSTEM',$1,'STRIPE_INVOICE_PAYMENT_FAILED','PAID_ACCESS_PRESERVED',$2::jsonb)`, [linked.rows[0].guildId, JSON.stringify({ invoiceId: invoice.id, subscriptionId, subscriptionStatus: linked.rows[0].status })]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function handleCheckoutExpired(session: Stripe.Checkout.Session, hook: StripeHookClaim, event: Stripe.Event) {
  const orderId = typeof session.metadata?.orderId === "string" ? session.metadata.orderId : null;
  const guildId = typeof session.metadata?.guildId === "string" ? session.metadata.guildId : null;
  if (!orderId || !guildId || !stripeModeMatches(session.livemode) || session.metadata?.environment !== configuredStripeEnvironment()) throw new Error("stripe_checkout_expired_unmatched");
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN"); await lockGuildBilling(client, guildId);
    const order = await client.query<{ id: string; status: string; subscriptionId: number | null }>(`SELECT id,status,"subscriptionId" FROM "BillingPaymentOrder" WHERE id=$1 AND "guildId"=$2 AND provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} AND "providerCheckoutId"=$3 FOR UPDATE`, [orderId, guildId, session.id]);
    if (!order.rowCount) throw new Error("stripe_checkout_expired_order_mismatch");
    const hasPaid = await client.query(`SELECT 1 FROM "BillingPaymentOrder" WHERE "subscriptionId"=(SELECT "subscriptionId" FROM "BillingPaymentOrder" WHERE id=$1) AND "providerInvoiceId" IS NOT NULL AND status='PAID' LIMIT 1`, [orderId]);
    const localSubscription = order.rows[0].subscriptionId
      ? await client.query<{ externalSubscriptionId: string | null }>(`SELECT "externalSubscriptionId" FROM "BillingSubscription" WHERE id=$1`, [order.rows[0].subscriptionId])
      : null;
    const externalSubscriptionId = localSubscription?.rows[0]?.externalSubscriptionId;
    const expectedSubscriptionId = externalSubscriptionId && !externalSubscriptionId.startsWith("checkout:") ? externalSubscriptionId : null;
    const terminalUnpaid = !hasPaid.rowCount && await hasTerminalUnpaidCheckout(stripeConfig(), session.id, orderId, guildId, expectedSubscriptionId);
    if (terminalUnpaid && ["CREATING", "PENDING", "UNCERTAIN"].includes(order.rows[0].status)) {
      await client.query(`UPDATE "BillingPaymentOrder" SET status='EXPIRED',"updatedAt"=NOW() WHERE id=$1`, [orderId]);
      await client.query(`UPDATE "BillingSubscription" SET status='CANCELED',metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),'{state}','"CHECKOUT_EXPIRED"'::jsonb,true),"updatedAt"=NOW() WHERE id=(SELECT "subscriptionId" FROM "BillingPaymentOrder" WHERE id=$1)`, [orderId]);
      await addStripeAudit(client, {
        guildId,
        action: "STRIPE_CHECKOUT_EXPIRED",
        reason: "CHECKOUT_SESSION_EXPIRED",
        afterState: {
          orderId,
          checkoutId: session.id,
          eventId: event.id,
          eventType: event.type,
          previousStatus: order.rows[0].status,
          status: "EXPIRED",
        },
      });
    }
    await attachHook(client, hook, orderId, event);
    await addWebhookTimeline(client, orderId, hook, event, order.rows[0].status, terminalUnpaid ? "EXPIRED" : order.rows[0].status, terminalUnpaid ? "CHECKOUT_EXPIRED" : hasPaid.rowCount ? "CHECKOUT_EXPIRED_AFTER_PAID_INVOICE" : "CHECKOUT_EXPIRY_UNCONFIRMED", { checkoutId: session.id });
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function handleRefundEvent(eventObject: Stripe.Refund, hook: StripeHookClaim, event: Stripe.Event) {
  const refundId = eventObject.id;
  if (!refundId) throw new Error("stripe_refund_id_missing");
  const stripe = stripeConfig();
  const refund = await stripe.refunds.retrieve(refundId);
  if (refund.id !== refundId) throw new Error("stripe_refund_identity_mismatch");
  const chargeId = id(refund.charge);
  if (!chargeId) throw new Error("stripe_refund_charge_missing");
  const charge = await stripe.charges.retrieve(chargeId);
  if (id(charge.payment_intent) !== id(refund.payment_intent)) throw new Error("stripe_refund_payment_mismatch");
  await correlateStripeRefund(charge, hook, event, false);
}

async function handleChargeRisk(eventObject: Stripe.Charge | Stripe.Dispute, hook: StripeHookClaim, event: Stripe.Event) {
  let charge: Stripe.Charge | null;
  if (event.type === "charge.refunded") {
    await correlateStripeRefund(eventObject as Stripe.Charge, hook, event, true);
    return;
  }
  if (event.type.startsWith("charge.dispute.")) {
    const dispute = eventObject as Stripe.Dispute;
    const chargeId = id(dispute.charge);
    charge = chargeId ? await stripeConfig().charges.retrieve(chargeId) : null;
  } else charge = eventObject as Stripe.Charge;
  const invoiceId = charge ? id((charge as unknown as { invoice?: unknown }).invoice) : null;
  const paymentIntent = charge ? id(charge.payment_intent) : null;
  const match = await databasePool.query<{ id: string; guildId: string; status: string; reviewState: string | null; reviewReason: string | null; subscriptionId: number | null }>(
    `SELECT id,"guildId",status,"reviewState","reviewReason","subscriptionId" FROM "BillingPaymentOrder"
     WHERE provider='STRIPE' AND environment=${stripeEnvironmentSqlLiteral()} AND (($1::text IS NOT NULL AND "providerInvoiceId"=$1) OR ($2::text IS NOT NULL AND "providerPaymentId"=$2))
     ORDER BY "paidAt" DESC NULLS LAST LIMIT 1`, [invoiceId, paymentIntent],
  );
  if (!match.rowCount) throw new Error("stripe_charge_risk_unmatched");
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN"); await lockGuildBilling(client, match.rows[0].guildId);
    const selected = await client.query<typeof match.rows[0]>(`SELECT id,"guildId",status,"reviewState","reviewReason","subscriptionId" FROM "BillingPaymentOrder" WHERE id=$1 FOR UPDATE`, [match.rows[0].id]);
    const order = selected.rows[0];
    if (event.type.startsWith("charge.dispute.") && paymentIntent) {
      const currentRisk = await stripePaymentRisk(stripeConfig(), paymentIntent);
      if (!currentRisk.hasRisk) {
        await attachHook(client, hook, order.id, event);
        await addWebhookTimeline(client, order.id, hook, event, order.status, order.status, "DISPUTE_NO_CURRENT_RISK", {
          chargeId: charge?.id ?? null,
          disputeId: (eventObject as Stripe.Dispute).id,
          disputeStatus: (eventObject as Stripe.Dispute).status,
          disputeEvidenceSource: "STRIPE_SIGNED_WEBHOOK",
        });
        await client.query("COMMIT");
        return;
      }
    }
    const disputeEvidence = event.type.startsWith("charge.dispute.")
      ? { disputeId: (eventObject as Stripe.Dispute).id, disputeStatus: (eventObject as Stripe.Dispute).status, disputeEvidenceSource: "STRIPE_SIGNED_WEBHOOK" }
      : {};
    await markReview(client, order, hook, event, "REFUND_OR_DISPUTE", { invoiceId, paymentIntent, chargeId: charge?.id ?? null, eventType: event.type, ...disputeEvidence });
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

export async function processStripeEvent(event: Stripe.Event) {
  if (!stripeModeMatches(event.livemode)) throw new Error("stripe_event_environment_mismatch");
  const hook = await persistStripeEvent(event);
  if (hook.processed) {
    if (event.type === "charge.refunded") await correlateStripeRefund(event.data.object as Stripe.Charge, hook, event, true, true);
    else if (event.type.startsWith("charge.dispute.")) await reconcileProcessedDisputeEvent(hook, event);
    return;
  }
  try {
    const object = event.data.object;
    if (event.type === "invoice.paid") await correlateInvoice(object as Stripe.Invoice, hook, event);
    else if (event.type === "invoice_payment.paid") await handleInvoicePaymentPaid(object as Stripe.InvoicePayment, hook, event);
    else if (event.type === "invoice.payment_failed") await handlePaymentFailed(object as Stripe.Invoice, hook, event);
    else if (event.type === "checkout.session.expired") await handleCheckoutExpired(object as Stripe.Checkout.Session, hook, event);
    else if (event.type.startsWith("customer.subscription.")) await syncSubscription(object as Stripe.Subscription, hook, event);
    else if (event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed") await handleRefundEvent(object as Stripe.Refund, hook, event);
    else if (event.type === "charge.refunded" || event.type.startsWith("charge.dispute.")) await handleChargeRisk(object as Stripe.Charge | Stripe.Dispute, hook, event);
    else await finishUnmatchedHook(databasePool, hook, event, "EVENT_RECORDED_WITHOUT_BILLING_TRANSITION");
  } catch (error) {
    const reason = error instanceof Error && /^[a-z0-9_]{1,80}$/.test(error.message) ? error.message : "stripe_webhook_processing_failed";
    await markStripeEventFailed(hook, reason);
    throw new Error(reason);
  }
}

export function verifyStripeWebhook(rawBody: string | Buffer, signature: string | null) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !signature) throw new Error("stripe_webhook_configuration_unavailable");
  return stripeConfig().webhooks.constructEvent(rawBody, signature, secret);
}
