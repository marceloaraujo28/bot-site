import "server-only";
import { createHash, randomUUID } from "crypto";
import { isIP } from "node:net";
import QRCode from "qrcode";
import { databasePool } from "@/lib/database";
import { hasActivePremium, lockGuildBilling } from "@/lib/billing";
import { paidAccessEnd } from "@/lib/paid-access-expiry";

const PRICES: Record<number, number> = { 1: 1700, 6: 9000, 12: 17000 };
const PIX_VALIDITY_SECONDS = 5 * 60;
const VALID_PAYMENT_REVIEW_REASONS = new Set([
  "PAID_AFTER_EXPIRY", "ACTIVE_PREMIUM", "AMOUNT_MISMATCH", "UNMATCHED_PAYMENT",
  "PAYMENT_MISMATCH", "DUPLICATE_PAYMENT", "REFUND_OR_DISPUTE", "MANUAL_REVIEW",
]);
// Give the provider time to register a payment made near expiry before querying it.
// This is a grace period, not a guarantee about provider or webhook latency.
const PIX_RECONCILIATION_GRACE_MS = 5 * 60 * 1000;
type Order = {
  id: string;
  guildId: string;
  provider: string | null;
  discordUserId: string;
  durationMonths: number;
  amountCents: number;
  subscriptionId: number | null;
  providerSubscriptionId?: string | null;
  providerSubscriptionReference?: string | null;
  providerSubscriptionState?: string | null;
  status: string;
  providerQrCodeId: string | null;
  paymentMethod: "PIX" | "CREDIT_CARD";
  providerCheckoutId: string | null;
  providerPaymentId: string | null;
  providerExpiresAt: Date | null;
  providerConfirmedAt: Date | null;
  reviewState: string | null;
  reviewReason: string | null;
  expiresAt: Date;
  qrPayload: string | null;
  qrImage: string | null;
  paidAt: Date | null;
  environment: string;
};

type AsaasPayment = {
  id?: unknown;
  invoiceNumber?: unknown;
  pixQrCodeId?: unknown;
  checkoutSession?: unknown;
  externalReference?: unknown;
  status?: unknown;
  billingType?: unknown;
  deleted?: unknown;
  value?: unknown;
  confirmedDate?: unknown;
  paymentDate?: unknown;
  clientPaymentDate?: unknown;
  dueDate?: unknown;
  refunds?: unknown;
  subscription?: unknown;
};

function validatedInvoiceNumber(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const invoiceNumber = value.trim();
  return /^[0-9]{1,32}$/.test(invoiceNumber) ? invoiceNumber : null;
}

type AsaasEvent = {
  id?: unknown;
  event: string;
  dateCreated?: unknown;
  payment?: AsaasPayment;
  checkout?: { id?: unknown; status?: unknown; externalReference?: unknown };
  subscription?: AsaasSubscription;
};

type AsaasSubscription = {
  id?: unknown;
  status?: unknown;
  cycle?: unknown;
  value?: unknown;
  billingType?: unknown;
  externalReference?: unknown;
  nextDueDate?: unknown;
  deleted?: unknown;
};

function config() {
  const environment = process.env.ASAAS_ENVIRONMENT;
  const apiKey = process.env.ASAAS_API_KEY;
  if ((environment !== "sandbox" && environment !== "production") || !apiKey) throw new Error("Asaas configuration unavailable");
  return { environment, apiKey, url: environment === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3" };
}

async function assertNoUnresolvedRecurringSubscription(client: { query: typeof databasePool.query }, guildId: string) {
  const active = await client.query(
    `SELECT 1 FROM "BillingSubscription"
     WHERE "guildId" = $1 AND provider = ANY($2::"BillingProvider"[]) AND metadata->>'recurring' = 'true'
       AND (provider = 'STRIPE' OR "externalSubscriptionId" NOT LIKE 'checkout:%')
       AND status IN ('ACTIVE','PAST_DUE','EXPIRED')
       AND COALESCE(metadata->'cancellation'->>'status','') <> 'CONFIRMED'
     LIMIT 1`, [guildId, ["STRIPE", "ASAAS"]],
  );
  if (active.rowCount) throw new Error("order_in_progress");
}

export function assertAsaasRefundConfiguration() {
  config();
}

export async function submitAdminAsaasRefund(refundId: number) {
  const settings = config();
  const client = await databasePool.connect();
  let request: { id: number; orderId: string; guildId: string; environment: string; providerPaymentId: string; amountCents: number; reason: string | null } | null = null;
  try {
    await client.query("BEGIN");
    const identity = await client.query<{ guildId: string }>(
      `SELECT p."guildId" FROM "BillingPaymentRefund" r JOIN "BillingPaymentOrder" p ON p.id = r."paymentOrderId" WHERE r.id = $1`, [refundId],
    );
    if (!identity.rowCount) throw new Error("refund_not_found");
    await lockGuildBilling(client, identity.rows[0].guildId);
    const result = await client.query<{ id: number; orderId: string; guildId: string; environment: string; providerPaymentId: string | null; amountCents: number; reason: string | null; status: string }>(
      `SELECT r.id, r."paymentOrderId" AS "orderId", p."guildId", p.environment, r."providerPaymentId", r."amountCents", r.reason, r.status::text AS status
       FROM "BillingPaymentRefund" r JOIN "BillingPaymentOrder" p ON p.id = r."paymentOrderId"
       WHERE r.id = $1 FOR UPDATE OF r,p`, [refundId],
    );
    if (!result.rowCount) throw new Error("refund_not_found");
    const row = result.rows[0];
    if (row.environment !== settings.environment || !row.providerPaymentId) throw new Error("refund_environment_mismatch");
    if (row.status !== "REQUESTED") {
      await client.query("COMMIT");
      return { refundId, status: row.status, reused: true };
    }
    await client.query(`UPDATE "BillingPaymentRefund" SET status = 'PROCESSING', "processedAt" = NOW(), "updatedAt" = NOW() WHERE id = $1 AND status = 'REQUESTED'`, [refundId]);
    await client.query(
      `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", reason, "actorDiscordUserId", "refundId", metadata)
       VALUES ($1,'REFUND',NOW(),'REFUND_SUBMISSION_STARTED','SYSTEM',$2,$3::jsonb)`,
      [row.orderId, refundId, JSON.stringify({ amountCents: row.amountCents })],
    );
    request = { id: row.id, orderId: row.orderId, guildId: row.guildId, environment: row.environment, providerPaymentId: row.providerPaymentId, amountCents: row.amountCents, reason: row.reason };
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  if (!request) return { refundId, status: "PROCESSING", reused: true };

  let response: Response;
  try {
    response = await fetch(`${settings.url}/payments/${encodeURIComponent(request.providerPaymentId)}/refund`, {
      method: "POST",
      headers: { access_token: settings.apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ value: request.amountCents / 100, description: request.reason }),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch {
    await appendRefundAttemptAudit(request, "REFUND_SUBMISSION_UNCERTAIN", "PROCESSING");
    return { refundId, status: "PROCESSING", uncertain: true };
  }

  if (!response.ok) {
    await appendRefundAttemptAudit(request, "REFUND_SUBMISSION_UNCERTAIN_MANUAL_RECONCILIATION", "PROCESSING");
    return { refundId, status: "PROCESSING", uncertain: true };
  }
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  const result = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const providerRefundId = nonEmptyString(result?.id);
  if (providerRefundId && nonEmptyString(result?.payment) === request.providerPaymentId && amountInCents(result?.value) === request.amountCents) {
    try {
      const payment = await asaas(`/payments/${encodeURIComponent(request.providerPaymentId)}`) as AsaasPayment;
      const status = await associateAndReconcileRefund(request, providerRefundId, payment);
      if (status) return { refundId, status };
    } catch {
      // An unavailable authoritative read leaves the reservation intact.
    }
  }
  await appendRefundAttemptAudit(request, "REFUND_RESPONSE_MANUAL_RECONCILIATION", "PROCESSING");
  return { refundId, status: "PROCESSING", uncertain: true };
}

async function appendRefundAttemptAudit(request: { id: number; orderId: string; guildId: string; providerPaymentId: string; amountCents: number }, reason: string, status: string, providerRefundId?: string | null) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, request.guildId);
    await client.query(`SELECT id FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [request.orderId]);
    const updated = await client.query(`UPDATE "BillingPaymentRefund" SET status = $2::"BillingPaymentRefundStatus", "providerRefundId" = COALESCE("providerRefundId",$3), "updatedAt" = NOW() WHERE id = $1 AND status = 'PROCESSING' RETURNING id`, [request.id, status, providerRefundId ?? null]);
    if (updated.rowCount) {
      await client.query(
        `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", reason, "actorDiscordUserId", "refundId", metadata)
         VALUES ($1,'REFUND',NOW(),$2,'SYSTEM',$3,$4::jsonb)`,
        [request.orderId, reason, request.id, JSON.stringify({ providerPaymentId: request.providerPaymentId, amountCents: request.amountCents, providerRefundId })],
      );
      await client.query(
        `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata)
         VALUES ('SYSTEM',$1,'ASAAS_REFUND_SUBMISSION',$2,$3::jsonb,$4::jsonb)`,
        [request.guildId, reason, JSON.stringify({ orderId: request.orderId, refundId: request.id, status }), JSON.stringify({ providerPaymentId: request.providerPaymentId, providerRefundId, amountCents: request.amountCents })],
      );
    }
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

function addUtcMonths(value: Date, months: number) {
  const result = new Date(value);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDayOfTargetMonth = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDayOfTargetMonth));
  return result;
}

function utcTimestamp(value: Date) {
  return value.toISOString().replace(/Z$/, "");
}

// Date-only provider fields are not precise enough to decide which side of a
// QR expiry an event occurred on. Accept only explicit RFC3339 instants.
function trustedProviderInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function trustedAsaasDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match) {
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.toISOString().slice(0, 10) === value.trim() ? date : null;
  }
  const instant = trustedProviderInstant(value);
  if (instant) return instant;
  const localDateTime = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/.exec(value.trim());
  if (!localDateTime) return null;
  const parsed = new Date(`${localDateTime[1]}T${localDateTime[2]}.${(localDateTime[3] ?? "0").padEnd(3, "0").slice(0, 3)}-03:00`);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function periodEndForAsaasCharge(dueDate: unknown, months: number) {
  const start = trustedAsaasDate(dueDate);
  if (!start) return null;
  const end = addUtcMonths(start, months);
  return { start, end };
}

function effectiveExpiry(order: Pick<Order, "providerExpiresAt" | "expiresAt">) {
  return order.providerExpiresAt ?? order.expiresAt;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function amountInCents(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const cents = Math.round(amount * 100);
  return Math.abs(amount * 100 - cents) < 1e-7 ? cents : null;
}

function trustedPaymentTimes(payment: AsaasPayment, eventAt: Date | null) {
  const providerTimes = [payment.paymentDate, payment.clientPaymentDate]
    .map(trustedProviderInstant)
    .filter((value): value is Date => value !== null);
  if (eventAt) providerTimes.push(eventAt);
  return providerTimes;
}

async function asaas(path: string, init: RequestInit = {}) {
  const { url, apiKey } = config();
  const response = await fetch(`${url}${path}`, { ...init, cache: "no-store", signal: AbortSignal.timeout(15000), headers: { "access_token": apiKey, "Content-Type": "application/json", "User-Agent": "AlbionEventBot/1.0", ...init.headers } });
  if (!response.ok) throw new Error(`Asaas request failed (${response.status})`);
  return response.json();
}

async function getAsaasSubscriptionState(subscriptionId: string): Promise<{ status: string; subscription: AsaasSubscription | null }> {
  try {
    const subscription = await asaas(`/subscriptions/${encodeURIComponent(subscriptionId)}`) as AsaasSubscription;
    if (nonEmptyString(subscription.id) !== subscriptionId) throw new Error("subscription_identity_mismatch");
    const status = subscription.deleted === true ? "DELETED" : nonEmptyString(subscription.status);
    if (!status) throw new Error("subscription_status_unavailable");
    return { status, subscription };
  } catch (error) {
    if (error instanceof Error && /\(404\)/.test(error.message)) return { status: "DELETED", subscription: null };
    throw error;
  }
}

export async function createPixOrder(guildId: string, discordUserId: string, months: number) {
  if (!Object.hasOwn(PRICES, months)) throw new Error("invalid_duration");
  const { environment } = config();
  const pixKey = process.env.ASAAS_PIX_KEY;
  if (!pixKey || !process.env.ASAAS_WEBHOOK_TOKEN) throw new Error("Payment configuration unavailable");
  const client = await databasePool.connect();
  let order: Order;
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-order:${guildId}`]);
    await assertNoUnresolvedRecurringSubscription(client, guildId);
    if (await hasActivePremium(client, guildId)) throw new Error("active_premium");
    // Only known, expired QR codes may leave the open set. Unknown outcomes
    // require operator reconciliation and never expire automatically.
    const existing = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND (status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') OR "reviewState" = 'OPEN') ORDER BY "createdAt" DESC FOR UPDATE`, [guildId]);
    if (existing.rows.some((candidate) => candidate.reviewState === "OPEN")) throw new Error("order_in_review");
    if (existing.rowCount) {
      order = existing.rows.find((candidate) => ["CREATING", "PENDING", "UNCERTAIN", "REVIEW"].includes(candidate.status))!;
      if (order.provider !== "ASAAS") throw new Error("order_in_progress");
      if (order.status === "PENDING" && order.providerQrCodeId && effectiveExpiry(order).getTime() + PIX_RECONCILIATION_GRACE_MS < Date.now()) {
        // Before allowing another charge, reconcile the expired QR with the
        // provider. Any receipt waits for the webhook, even if it arrived late.
        const payments = await asaas(`/payments?pixQrCodeId=${encodeURIComponent(order.providerQrCodeId)}&limit=1`);
        if (!Array.isArray(payments.data) || payments.data.length > 0) throw new Error("order_in_progress");
        await client.query(`UPDATE "BillingPaymentOrder" SET status = 'EXPIRED', "updatedAt" = NOW() WHERE id = $1`, [order.id]);
        await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_ORDER_STATUS','EXPIRED',$2::jsonb)`, [guildId, JSON.stringify({ orderId: order.id, status: 'EXPIRED' })]);
      } else {
        if (order.paymentMethod !== "PIX" || order.discordUserId !== discordUserId || order.durationMonths !== months || order.status !== "PENDING" || effectiveExpiry(order).getTime() <= Date.now()) throw new Error("order_in_progress");
        await client.query("COMMIT");
        return order;
      }
    }
    const id = randomUUID();
    const created = await client.query<Order>(`INSERT INTO "BillingPaymentOrder" (id, "guildId", "discordUserId", "durationMonths", "amountCents", environment, "expiresAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,NOW() + INTERVAL '3 minutes',NOW()) RETURNING *`, [id, guildId, discordUserId, months, PRICES[months], environment]);
    order = created.rows[0];
    await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ($1,$2,'ASAAS_ORDER_CREATED','PIX',$3::jsonb)`, [discordUserId, guildId, JSON.stringify({ orderId: id, durationMonths: months, amountCents: PRICES[months], environment })]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }

  try {
    const requestStartedAt = Date.now();
    const qr = await asaas("/pix/qrCodes/static", { method: "POST", body: JSON.stringify({ addressKey: pixKey, description: `Premium ${months} months`, value: PRICES[months] / 100, format: "ALL", expirationSeconds: PIX_VALIDITY_SECONDS, allowsMultiplePayments: false, externalReference: order.id }) });
    if (typeof qr.id !== "string" || typeof qr.payload !== "string" || !qr.payload || qr.payload.length > 16384) throw new Error("Invalid QR response");
    let pixPayload: string | null = null;
    let payloadImage: string | null = null;
    if (qr.payload.startsWith("000201")) {
      pixPayload = qr.payload;
    } else if (/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(qr.payload)) {
      const decoded = Buffer.from(qr.payload, "base64");
      const text = decoded.toString("utf8");
      if (decoded.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) payloadImage = decoded.toString("base64");
      else if (text.startsWith("000201") && Buffer.from(text, "utf8").equals(decoded)) pixPayload = text;
    }
    if (!pixPayload && !payloadImage) throw new Error("Unsupported QR payload");
    const providerImage = typeof qr.encodedImage === "string" && qr.encodedImage ? qr.encodedImage : typeof qr.image === "string" && qr.image ? qr.image : null;
    const image = providerImage ? providerImage.replace(/^data:image\/png;base64,/, "") : payloadImage ?? (pixPayload ? (await QRCode.toDataURL(pixPayload, { errorCorrectionLevel: "M", margin: 2, width: 320 })).replace(/^data:image\/png;base64,/, "") : null);
    // Start the displayed clock before the provider request, never later than
    // the actual QR validity due to network latency.
    const providerExpiresAt = trustedProviderInstant(qr.expirationDate ?? qr.expiresAt);
    const fallbackExpiresAt = new Date(requestStartedAt + PIX_VALIDITY_SECONDS * 1000);
    const updated = await databasePool.query<Order>(`WITH changed AS (UPDATE "BillingPaymentOrder" SET status = 'PENDING', "providerQrCodeId" = $2, "qrPayload" = $3, "qrImage" = $4, "expiresAt" = $5, "providerExpiresAt" = $6, "updatedAt" = NOW() WHERE id = $1 AND status = 'CREATING' RETURNING *) , audit AS (INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") SELECT 'SYSTEM', "guildId", 'ASAAS_ORDER_STATUS', 'PENDING', jsonb_build_object('orderId',id,'status','PENDING') FROM changed) SELECT * FROM changed`, [order.id, qr.id, pixPayload, image, fallbackExpiresAt, providerExpiresAt]);
    if (updated.rowCount) return updated.rows[0];
    const current = await databasePool.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1`, [order.id]);
    if (!current.rowCount) throw new Error("Order disappeared");
    return current.rows[0];
  } catch (error) {
    await databasePool.query(`WITH changed AS (UPDATE "BillingPaymentOrder" SET status = 'UNCERTAIN', "updatedAt" = NOW() WHERE id = $1 AND status = 'CREATING' RETURNING *) INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") SELECT 'SYSTEM', "guildId", 'ASAAS_ORDER_STATUS', 'UNCERTAIN', jsonb_build_object('orderId',id,'status','UNCERTAIN') FROM changed`, [order.id]);
    throw error;
  }
}

const CARD_CHECKOUT_VALIDITY_MINUTES = 30;
const CARD_CHECKOUT_GRACE_MS = 5 * 60 * 1000;

function checkoutUrl(checkoutId: string, environment: string) {
  const checkoutPath = environment === "sandbox"
    ? "https://sandbox.asaas.com/000/checkoutSession/show/"
    : "https://asaas.com/checkoutSession/show?id=";
  return `${checkoutPath}${encodeURIComponent(checkoutId)}`;
}

function checkoutCallbackBaseUrl() {
  const configured = process.env.ASAAS_CHECKOUT_CALLBACK_BASE_URL;
  let base: URL;
  try {
    if (!configured) throw new Error("missing_callback_base_url");
    base = new URL(configured);
  } catch {
    throw new Error("Payment configuration unavailable");
  }
  const hostname = base.hostname.toLowerCase();
  if (base.protocol !== "https:" || !hostname || !hostname.includes(".") || isIP(hostname) !== 0 || hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") || hostname.endsWith(".internal") || base.username || base.password || base.search || base.hash ||
    (base.pathname !== "/" && base.pathname !== "")) {
    throw new Error("Payment configuration unavailable");
  }
  return base;
}

export async function createCardCheckoutOrder(guildId: string, discordUserId: string, months: number) {
  if (!Object.hasOwn(PRICES, months)) throw new Error("invalid_duration");
  // Validate before reserving an order so a bad/missing callback URL does not
  // leave a local CREATING/UNCERTAIN order or contact the payment provider.
  const base = checkoutCallbackBaseUrl();
  const environment = config().environment;
  if (!process.env.ASAAS_WEBHOOK_TOKEN) throw new Error("Payment configuration unavailable");
  const client = await databasePool.connect();
  let order: Order;
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-order:${guildId}`]);
    await assertNoUnresolvedRecurringSubscription(client, guildId);
    if (await hasActivePremium(client, guildId)) throw new Error("active_premium");
    const existing = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND (status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') OR "reviewState" = 'OPEN') ORDER BY "createdAt" DESC FOR UPDATE`, [guildId]);
    if (existing.rows.some((candidate) => candidate.reviewState === "OPEN")) throw new Error("order_in_review");
    if (existing.rowCount) {
      order = existing.rows.find((candidate) => ["CREATING", "PENDING", "UNCERTAIN", "REVIEW"].includes(candidate.status))!;
      if (order.provider !== "ASAAS") throw new Error("order_in_progress");
      if (order.paymentMethod === "CREDIT_CARD" && order.status === "PENDING" && order.providerCheckoutId && effectiveExpiry(order).getTime() > Date.now() && order.discordUserId === discordUserId && order.durationMonths === months) {
        await client.query("COMMIT");
        return order;
      }
      if (order.paymentMethod === "CREDIT_CARD" && order.status === "PENDING" && order.providerCheckoutId && effectiveExpiry(order).getTime() + CARD_CHECKOUT_GRACE_MS < Date.now()) {
        // Do not assume that local expiry means the provider Checkout can no
        // longer be paid. Wait for CHECKOUT_EXPIRED/CANCELED before reopening.
        throw new Error("order_in_progress");
      } else throw new Error("order_in_progress");
    }
    const id = randomUUID();
    const created = await client.query<Order>(`INSERT INTO "BillingPaymentOrder" (id, "guildId", "discordUserId", "durationMonths", "amountCents", "paymentMethod", environment, "expiresAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,'CREDIT_CARD',$6,NOW() + INTERVAL '35 minutes',NOW()) RETURNING *`, [id, guildId, discordUserId, months, PRICES[months], environment]);
    order = created.rows[0];
    const cycle = months === 1 ? "MONTHLY" : months === 6 ? "SEMIANNUALLY" : "YEARLY";
    const placeholder = await client.query<{ id: number }>(
      `INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "createdByDiscordUserId", metadata, "updatedAt")
       VALUES ($1,'BUNDLE','ASAAS','PAST_DUE',$2,$3,$4::jsonb,NOW()) RETURNING id`,
      [guildId, `checkout:${id}`, discordUserId, JSON.stringify({ recurring: true, state: "AWAITING_FIRST_PAYMENT", checkoutOrderId: id, environment, durationMonths: months, amountCents: PRICES[months], cycle })],
    );
    await client.query(`UPDATE "BillingPaymentOrder" SET "subscriptionId" = $2 WHERE id = $1`, [id, placeholder.rows[0].id]);
    order.subscriptionId = placeholder.rows[0].id;
    await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ($1,$2,'ASAAS_ORDER_CREATED','CREDIT_CARD',$3::jsonb)`, [discordUserId, guildId, JSON.stringify({ orderId: id, durationMonths: months, amountCents: PRICES[months], environment, paymentMethod: "CREDIT_CARD" })]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }

  try {
    const requestStartedAt = Date.now();
    const planPath = `/pt-BR/dashboard/${encodeURIComponent(guildId)}/plans`;
    const callback = {
      successUrl: new URL(`${planPath}?checkout=success`, base).toString(),
      cancelUrl: new URL(`${planPath}?checkout=canceled`, base).toString(),
      expiredUrl: new URL(`${planPath}?checkout=expired`, base).toString(),
    };
    const response = await asaas("/checkouts", { method: "POST", body: JSON.stringify({
      billingTypes: ["CREDIT_CARD"],
      chargeTypes: ["RECURRENT"],
      minutesToExpire: CARD_CHECKOUT_VALIDITY_MINUTES,
      externalReference: order.id,
      callback,
      items: [{ name: `Premium ${months} ${months === 1 ? "month" : "months"}`, description: "Albion Event Bot Premium", quantity: 1, value: PRICES[months] / 100 }],
      subscription: {
        cycle: months === 1 ? "MONTHLY" : months === 6 ? "SEMIANNUALLY" : "YEARLY",
        // Asaas interprets this as the first charge, not the first renewal.
        nextDueDate: new Date().toISOString().slice(0, 10),
        externalReference: order.id,
      },
    }) }) as { id?: unknown };
    const providerCheckoutId = nonEmptyString(response.id);
    if (!providerCheckoutId) throw new Error("Invalid Checkout response");
    const fallbackExpiresAt = new Date(requestStartedAt + CARD_CHECKOUT_VALIDITY_MINUTES * 60_000);
    const updated = await databasePool.query<Order>(`WITH changed AS (UPDATE "BillingPaymentOrder" SET status = 'PENDING', "providerCheckoutId" = $2, "providerExpiresAt" = $3::timestamptz, "expiresAt" = $3::timestamptz + INTERVAL '5 minutes', "updatedAt" = NOW() WHERE id = $1 AND status = 'CREATING' RETURNING *), audit AS (INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") SELECT 'SYSTEM',"guildId",'ASAAS_ORDER_STATUS','PENDING',jsonb_build_object('orderId',id,'status','PENDING','paymentMethod','CREDIT_CARD') FROM changed) SELECT * FROM changed`, [order.id, providerCheckoutId, fallbackExpiresAt]);
    if (updated.rowCount) return updated.rows[0];
    const current = await databasePool.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1`, [order.id]);
    if (!current.rowCount) throw new Error("Order disappeared");
    return current.rows[0];
  } catch (error) {
    await databasePool.query(`WITH changed AS (UPDATE "BillingPaymentOrder" SET status = 'UNCERTAIN', "updatedAt" = NOW() WHERE id = $1 AND status = 'CREATING' RETURNING *) INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") SELECT 'SYSTEM', "guildId", 'ASAAS_ORDER_STATUS', 'UNCERTAIN', jsonb_build_object('orderId',id,'status','UNCERTAIN','paymentMethod','CREDIT_CARD') FROM changed`, [order.id]);
    throw error;
  }
}

export async function getPixOrder(guildId: string, orderId: string) {
  const result = await databasePool.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 AND "guildId" = $2 AND provider = 'ASAAS'`, [orderId, guildId]);
  return result.rows[0] ?? null;
}

export async function getActivePixOrder(guildId: string) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-order:${guildId}`]);
    const result = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND provider = 'ASAAS' AND status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') FOR UPDATE`, [guildId]);
    const order = result.rows[0];
    if (order?.paymentMethod === "PIX" && order.status === "PENDING" && order.providerQrCodeId && effectiveExpiry(order).getTime() + PIX_RECONCILIATION_GRACE_MS < Date.now()) {
      // Allow late confirmations to arrive before reconciling against Asaas.
      const payments = await asaas(`/payments?pixQrCodeId=${encodeURIComponent(order.providerQrCodeId)}&limit=1`);
      if (Array.isArray(payments.data) && payments.data.length === 0) {
        await client.query(`UPDATE "BillingPaymentOrder" SET status = 'EXPIRED', "updatedAt" = NOW() WHERE id = $1`, [order.id]);
        await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_ORDER_STATUS','EXPIRED',$2::jsonb)`, [guildId, JSON.stringify({ orderId: order.id, status: "EXPIRED" })]);
        await client.query("COMMIT");
        return null;
      }
    }
    await client.query("COMMIT");
    return order ?? null;
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

export function publicOrder(order: Order) {
  return { id: order.id, status: order.status, paymentMethod: order.paymentMethod, checkoutUrl: order.paymentMethod === "CREDIT_CARD" && order.providerCheckoutId ? checkoutUrl(order.providerCheckoutId, order.environment) : null, months: order.durationMonths, amountCents: order.amountCents, expiresAt: effectiveExpiry(order), qrPayload: order.qrPayload, qrImage: order.qrImage };
}

export async function cancelRecurringAsaasSubscription(
  guildId: string,
  discordUserId: string,
) {
  const settings = config();
  const client = await databasePool.connect();
  let cancellationInFlight = false;
  let cancellationAttemptAt = "";
  let subscription: { id: number; externalSubscriptionId: string; environment: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; cancellation: Record<string, unknown> | null };
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    const result = await client.query<{ id: number; externalSubscriptionId: string | null; environment: string | null; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; cancellation: Record<string, unknown> | null }>(
      `SELECT id, "externalSubscriptionId", metadata->>'environment' AS environment,
         "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd", "cancelAtPeriodEnd", metadata->'cancellation' AS cancellation
       FROM "BillingSubscription" WHERE "guildId" = $1 AND provider = 'ASAAS' AND product = 'BUNDLE'
         AND metadata->>'recurring' = 'true' AND status IN ('ACTIVE','EXPIRED','PAST_DUE')
         AND "externalSubscriptionId" NOT LIKE 'checkout:%' AND metadata->>'state' IS DISTINCT FROM 'AWAITING_FIRST_PAYMENT'
       ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`, [guildId],
    );
    const current = result.rows[0];
    if (!current || !current.externalSubscriptionId) throw new Error("recurring_subscription_not_found");
    subscription = { ...current, externalSubscriptionId: current.externalSubscriptionId, environment: current.environment ?? "" };
    if (subscription.environment !== settings.environment) throw new Error("subscription_environment_mismatch");
    if (subscription.cancelAtPeriodEnd) {
      await client.query("COMMIT");
      return { canceled: true, alreadyCanceled: true, currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null };
    }
    const previousCancellation = subscription.cancellation ?? {};
    const now = new Date();
    if (nonEmptyString(previousCancellation.status) === "REQUESTED" && previousCancellation.lastAttemptAt &&
      now.getTime() - new Date(String(previousCancellation.lastAttemptAt)).getTime() < 30_000) {
      cancellationInFlight = true;
      await client.query("COMMIT");
    } else {
    cancellationAttemptAt = now.toISOString();
    const cancellationMetadata = {
      ...previousCancellation,
      status: "REQUESTED",
      requestedAt: previousCancellation.requestedAt ?? cancellationAttemptAt,
      lastAttemptAt: cancellationAttemptAt,
      requestedByDiscordUserId: previousCancellation.requestedByDiscordUserId ?? discordUserId,
    };
    await client.query(
      `UPDATE "BillingSubscription" SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{cancellation}', $2::jsonb, true), "updatedAt" = $3 WHERE id = $1`,
      [subscription.id, JSON.stringify(cancellationMetadata), utcTimestamp(now)],
    );
    await client.query("COMMIT");
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  if (cancellationInFlight) throw new Error("subscription_cancellation_uncertain");

  const finalize = async (providerStatus: string) => {
    const finalizeClient = await databasePool.connect();
    try {
      await finalizeClient.query("BEGIN");
      await lockGuildBilling(finalizeClient, guildId);
      const locked = await finalizeClient.query<{ id: number; metadata: Record<string, unknown> | null }>(`SELECT id, metadata FROM "BillingSubscription" WHERE id = $1 AND "guildId" = $2 FOR UPDATE`, [subscription.id, guildId]);
      if (!locked.rowCount) throw new Error("recurring_subscription_not_found");
      const now = new Date();
      const currentMetadata = locked.rows[0].metadata ?? {};
      const currentCancellation = currentMetadata.cancellation as Record<string, unknown> | undefined;
      if (currentCancellation?.lastAttemptAt !== cancellationAttemptAt) throw new Error("subscription_cancellation_uncertain");
      const finalized = await finalizeClient.query(
        `UPDATE "BillingSubscription" SET "cancelAtPeriodEnd" = true,
           metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{cancellation}', $2::jsonb, true),
           "updatedAt" = $3 WHERE id = $1 AND metadata->'cancellation'->>'lastAttemptAt' = $4`,
        [subscription.id, JSON.stringify({ ...currentCancellation, status: "CONFIRMED", confirmedAt: now.toISOString(), requestedAt: currentCancellation.requestedAt ?? now.toISOString(), requestedByDiscordUserId: currentCancellation.requestedByDiscordUserId ?? discordUserId, providerStatus }), utcTimestamp(now), cancellationAttemptAt],
      );
      if (!finalized.rowCount) throw new Error("subscription_cancellation_uncertain");
      const order = await finalizeClient.query<{ id: string }>(`SELECT id FROM "BillingPaymentOrder" WHERE "subscriptionId" = $1 ORDER BY "paidAt" DESC NULLS LAST LIMIT 1`, [subscription.id]);
      if (order.rowCount) await finalizeClient.query(
        `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", reason, "actorDiscordUserId", metadata)
         VALUES ($1,'ADMIN_ACTION',$2,$5,$3,$4::jsonb)`,
        [order.rows[0].id, utcTimestamp(now), discordUserId, JSON.stringify({ subscriptionId: subscription.id, currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null, providerStatus }), "RECURRING_CANCELLATION_CONFIRMED"],
      );
      await finalizeClient.query(
        `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata)
         VALUES ($1,$2,$5,$6,$3::jsonb,$4::jsonb)`,
        [discordUserId, guildId, JSON.stringify({ subscriptionId: subscription.id, cancelAtPeriodEnd: true, currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null }), JSON.stringify({ providerStatus, externalSubscriptionId: subscription.externalSubscriptionId }), "ASAAS_RECURRING_CANCELLED", "CANCEL_AT_PERIOD_END"],
      );
      await finalizeClient.query("COMMIT");
    } catch (error) { await finalizeClient.query("ROLLBACK"); throw error; }
    finally { finalizeClient.release(); }
  };

  try {
    const cancellationState = nonEmptyString(subscription.cancellation?.status);
    if (cancellationState === "REQUESTED" && subscription.cancellation?.lastAttemptAt &&
      Date.now() - new Date(String(subscription.cancellation.lastAttemptAt)).getTime() < 30_000) {
      throw new Error("subscription_cancellation_uncertain");
    }
    if (["REQUESTED", "UNCERTAIN"].includes(cancellationState ?? "")) {
      const provider = await getAsaasSubscriptionState(subscription.externalSubscriptionId);
      if (["INACTIVE", "DELETED", "EXPIRED"].includes(provider.status)) {
        await finalize(provider.status);
        return { canceled: true, alreadyCanceled: false, currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null };
      }
    }
    const response = await asaas(`/subscriptions/${encodeURIComponent(subscription.externalSubscriptionId)}`, { method: "DELETE" }) as AsaasSubscription;
    const providerStatus = nonEmptyString(response.status) ?? "INACTIVE";
    if (!["INACTIVE", "DELETED", "EXPIRED"].includes(providerStatus)) {
      const provider = await getAsaasSubscriptionState(subscription.externalSubscriptionId);
      if (!["INACTIVE", "DELETED", "EXPIRED"].includes(provider.status)) throw new Error("subscription_cancellation_uncertain");
      await finalize(provider.status);
    } else await finalize(providerStatus);
    return { canceled: true, alreadyCanceled: false, currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null };
  } catch (error) {
    const uncertainClient = await databasePool.connect();
    try {
      await uncertainClient.query(
        `UPDATE "BillingSubscription" SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{cancellation,status}', '"UNCERTAIN"'::jsonb, true), "updatedAt" = NOW()
         WHERE id = $1 AND metadata->'cancellation'->>'status' = 'REQUESTED' AND metadata->'cancellation'->>'lastAttemptAt' = $2`,
        [subscription.id, cancellationAttemptAt],
      );
    } finally { uncertainClient.release(); }
    throw new Error("subscription_cancellation_uncertain", { cause: error });
  }
}

function webhookEventId(event: AsaasEvent, paymentId: string | null) {
  const suppliedId = nonEmptyString(event.id);
  const checkoutId = nonEmptyString(event.checkout?.id);
  const subscriptionId = nonEmptyString(event.subscription?.id);
  return suppliedId ?? `payment:${event.event}:${paymentId ?? checkoutId ?? subscriptionId ?? "unknown"}`;
}

function isActionableEvent(eventType: string) {
  return eventType === "PAYMENT_CONFIRMED" || eventType === "PAYMENT_RECEIVED" || eventType === "PAYMENT_OVERDUE" ||
    eventType === "PAYMENT_REFUND_IN_PROGRESS" || eventType === "PAYMENT_REFUNDED" ||
    eventType === "PAYMENT_PARTIALLY_REFUNDED" || eventType === "PAYMENT_REFUND_DENIED" || eventType.startsWith("PAYMENT_CHARGEBACK_") ||
    ["CHECKOUT_CREATED", "CHECKOUT_PAID", "CHECKOUT_CANCELED", "CHECKOUT_EXPIRED", "SUBSCRIPTION_CREATED", "SUBSCRIPTION_UPDATED", "SUBSCRIPTION_INACTIVATED", "SUBSCRIPTION_DELETED"].includes(eventType);
}

async function persistWebhook(event: AsaasEvent, eventId: string): Promise<{ id: number; processed: boolean; exactEnvelope: boolean; claimToken: string; flexibleRetry: { qrCodeIdAdded: boolean; externalReferenceAdded: boolean } | null }> {
  const claimToken = `processing:${randomUUID()}`;
  const paymentId = nonEmptyString(event.payment?.id);
  const qrCodeId = nonEmptyString(event.payment?.pixQrCodeId);
  const externalReference = nonEmptyString(event.payment?.externalReference);
  const checkoutId = nonEmptyString(event.checkout?.id);
  const subscriptionId = nonEmptyString(event.subscription?.id) ?? nonEmptyString(event.payment?.subscription);
  const providerEventAt = trustedProviderInstant(event.dateCreated);
  const payload = JSON.stringify({
    eventId,
    eventType: event.event,
    paymentId,
    pixQrCodeId: qrCodeId,
    externalReference,
    checkoutId,
    subscriptionId,
  });
  const inserted = await databasePool.query<{ id: number; status: string }>(
    `INSERT INTO "BillingWebhookEvent" AS existing
       (provider, "externalEventId", payload, "providerEventType", "providerPaymentId", "providerQrCodeId", "externalReference", "providerEventAt", "lastError")
     VALUES ('ASAAS',$1,$2::jsonb,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (provider, "externalEventId") DO UPDATE
       SET status = 'RECEIVED', "lastError" = $8, "receivedAt" = NOW()
       WHERE existing.status <> 'PROCESSED'
         AND (existing.payload->>'eventType' = EXCLUDED.payload->>'eventType'
           OR (existing.payload->>'eventType' IS NULL AND existing.payload->>'event' = EXCLUDED.payload->>'eventType'))
         AND COALESCE(NULLIF(existing.payload->>'paymentId',''), NULLIF(existing."providerPaymentId",'')) IS NOT DISTINCT FROM NULLIF(EXCLUDED.payload->>'paymentId','')
         AND COALESCE(NULLIF(existing.payload->>'pixQrCodeId',''), NULLIF(existing.payload->>'providerQrCodeId','')) IS NOT DISTINCT FROM NULLIF(EXCLUDED.payload->>'pixQrCodeId','')
         AND NULLIF(existing.payload->>'externalReference','') IS NOT DISTINCT FROM NULLIF(EXCLUDED.payload->>'externalReference','')
         AND NULLIF(existing.payload->>'checkoutId','') IS NOT DISTINCT FROM NULLIF(EXCLUDED.payload->>'checkoutId','')
         AND NULLIF(existing.payload->>'subscriptionId','') IS NOT DISTINCT FROM NULLIF(EXCLUDED.payload->>'subscriptionId','')
         AND (existing."lastError" IS NULL OR existing."lastError" NOT LIKE 'processing%' OR existing."receivedAt" < NOW() - INTERVAL '5 minutes')
     RETURNING id, status`,
    [eventId, payload, event.event, paymentId, qrCodeId, externalReference, providerEventAt, claimToken],
  );
  if (inserted.rowCount) return { id: inserted.rows[0].id, processed: false, exactEnvelope: false, claimToken, flexibleRetry: null };

  const existing = await databasePool.query<{
    id: number;
    status: string;
    providerEventType: string | null;
    providerPaymentId: string | null;
    providerQrCodeId: string | null;
    externalReference: string | null;
    payload: unknown;
    lastError: string | null;
    receivedAt: Date;
  }>(
    `SELECT id, status, "providerEventType", "providerPaymentId", "providerQrCodeId", "externalReference", payload, "lastError", "receivedAt"
     FROM "BillingWebhookEvent" WHERE provider = 'ASAAS' AND "externalEventId" = $1`,
    [eventId],
  );
  const prior = existing.rows[0];
  if (!prior) throw new Error("webhook_persistence_failed");
  const original = prior.payload && typeof prior.payload === "object" ? prior.payload as Record<string, unknown> : {};
  const originalId = original.eventId ?? original.id;
  const originalPaymentId = nonEmptyString(original.paymentId) ?? nonEmptyString(original.providerPaymentId) ?? nonEmptyString(prior.providerPaymentId);
  const originalQrCodeId = nonEmptyString(original.pixQrCodeId) ?? nonEmptyString(original.providerQrCodeId) ?? nonEmptyString(prior.providerQrCodeId);
  const originalExternalReference = nonEmptyString(original.externalReference) ?? nonEmptyString(prior.externalReference);
  const originalCheckoutId = nonEmptyString(original.checkoutId);
  const originalSubscriptionId = nonEmptyString(original.subscriptionId);
  const originalEventType = original.eventType ?? original.event;
  const idMatches = originalId === undefined || originalId === eventId;
  const hasPaymentAnchor = paymentId !== null && originalPaymentId === paymentId || qrCodeId !== null && originalQrCodeId === qrCodeId || checkoutId !== null && originalCheckoutId === checkoutId;
  const paymentIdentifiersAgree = !(paymentId !== null && originalPaymentId !== undefined && originalPaymentId !== null && originalPaymentId !== paymentId) &&
    !(qrCodeId !== null && originalQrCodeId !== undefined && originalQrCodeId !== null && originalQrCodeId !== qrCodeId);
  const referenceMatches = originalExternalReference === externalReference;
  const sameEnvelope = original.eventType === event.event && originalPaymentId === paymentId &&
    originalQrCodeId === qrCodeId && originalExternalReference === externalReference && originalCheckoutId === checkoutId && idMatches;
  const sameLegacy = original.event === event.event && hasPaymentAnchor && paymentIdentifiersAgree && referenceMatches && idMatches &&
    (originalCheckoutId === null || checkoutId === null || originalCheckoutId === checkoutId);
  const sameLegacyEnvelope = sameLegacy && originalEventType === event.event && originalPaymentId === paymentId &&
    originalQrCodeId === qrCodeId && originalExternalReference === externalReference && originalCheckoutId === checkoutId;
  const qrCodeIdAdded = originalQrCodeId == null && qrCodeId !== null;
  const externalReferenceAdded = originalExternalReference == null && externalReference !== null;
  const needsOptionalEnrichment = qrCodeIdAdded || externalReferenceAdded;
  const sameExplicitRetryIdentity = nonEmptyString(event.id) !== null && nonEmptyString(event.id) === eventId &&
    originalId === eventId && originalEventType === event.event && paymentId !== null && originalPaymentId === paymentId &&
    (originalQrCodeId == null || originalQrCodeId === qrCodeId) &&
    (originalExternalReference == null || originalExternalReference === externalReference);
  const sameFailedRetryIdentity = prior.status === "FAILED" &&
    nonEmptyString(event.id) !== null && nonEmptyString(event.id) === eventId &&
    originalId === eventId && originalEventType === event.event &&
    (originalPaymentId == null || paymentId == null || originalPaymentId === paymentId) &&
    (originalQrCodeId == null || qrCodeId == null || originalQrCodeId === qrCodeId) &&
    (originalExternalReference == null || externalReference == null || originalExternalReference === externalReference) &&
    (originalCheckoutId == null || checkoutId == null || originalCheckoutId === checkoutId) &&
    ((paymentId !== null && originalPaymentId === paymentId) ||
      (qrCodeId !== null && originalQrCodeId === qrCodeId) ||
      (externalReference !== null && originalExternalReference === externalReference) ||
      (checkoutId !== null && originalCheckoutId === checkoutId));
  const retryableStatus = prior.status === "FAILED" || prior.status === "RECEIVED";
  const sameFlexibleRetry = retryableStatus && needsOptionalEnrichment && sameExplicitRetryIdentity;
  const ordinaryMatch = sameEnvelope || sameLegacyEnvelope || sameFailedRetryIdentity;
  if ((!ordinaryMatch && !sameFlexibleRetry) || originalSubscriptionId !== subscriptionId) {
    throw new Error("duplicate_event_conflict");
  }
  if (prior.status === "PROCESSED") return { id: prior.id, processed: true, exactEnvelope: sameEnvelope, claimToken, flexibleRetry: null };
  if (prior.lastError?.startsWith("processing") && prior.receivedAt && prior.receivedAt.getTime() >= Date.now() - 5 * 60 * 1000) {
    throw new Error("webhook_processing");
  }
  if (sameFlexibleRetry) {
    const claimed = await databasePool.query<{ id: number }>(
      `UPDATE "BillingWebhookEvent" SET status = 'RECEIVED', "lastError" = $2, "receivedAt" = NOW()
       WHERE id = $1 AND provider = 'ASAAS' AND "externalEventId" = $3 AND status IN ('FAILED','RECEIVED')
         AND COALESCE(payload->>'eventId', payload->>'id') = $3
         AND COALESCE(payload->>'eventType', payload->>'event') = $4
         AND COALESCE(payload->>'paymentId', payload->>'providerPaymentId') = $5
         AND (NULLIF(payload->>'pixQrCodeId','') IS NULL OR payload->>'pixQrCodeId' = $6)
         AND (NULLIF(payload->>'externalReference','') IS NULL OR payload->>'externalReference' = $7)
         AND ("lastError" IS NULL OR "lastError" NOT LIKE 'processing%' OR "receivedAt" < NOW() - INTERVAL '5 minutes')
       RETURNING id`, [prior.id, claimToken, eventId, event.event, paymentId, qrCodeId, externalReference],
    );
    if (claimed.rowCount) return { id: prior.id, processed: false, exactEnvelope: false, claimToken, flexibleRetry: { qrCodeIdAdded, externalReferenceAdded } };
    throw new Error("webhook_processing");
  }
  if (ordinaryMatch) {
    const claimed = await databasePool.query<{ id: number }>(
      `UPDATE "BillingWebhookEvent" SET status = 'RECEIVED', "lastError" = $2, "receivedAt" = NOW()
       WHERE id = $1 AND status <> 'PROCESSED'
         AND ("lastError" IS NULL OR "lastError" NOT LIKE 'processing%' OR "receivedAt" < NOW() - INTERVAL '5 minutes')
       RETURNING id`, [prior.id, claimToken],
    );
    if (claimed.rowCount) return { id: prior.id, processed: false, exactEnvelope: false, claimToken, flexibleRetry: null };
    throw new Error("webhook_processing");
  }
  throw new Error("webhook_claim_failed");
}

async function auditProcessedWebhookReplay(webhookId: number) {
  try {
    // This is one audit row per valid replay delivery observed. It deliberately
    // does not deduplicate observations and reads correlation only from stored rows.
    await databasePool.query(
      `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState")
       SELECT 'SYSTEM', p."guildId", 'ASAAS_WEBHOOK_REPLAY', 'REPLAY_IGNORED',
         jsonb_build_object('orderId', p.id, 'webhookEventId', w.id, 'externalEventId', w."externalEventId", 'outcome', 'REPLAY_IGNORED')
       FROM "BillingWebhookEvent" w
       JOIN "BillingPaymentOrder" p ON p.id = w."paymentOrderId" AND p.provider = 'ASAAS'
       WHERE w.id = $1 AND w.provider = 'ASAAS' AND w.status = 'PROCESSED' AND w."paymentOrderId" = p.id`,
      [webhookId],
    );
  } catch {
    // Replay processing was already completed; keep its successful response if
    // this best-effort per-delivery audit insert is temporarily unavailable.
    console.error("Could not record the audit entry for a processed Asaas webhook replay.");
  }
}

async function markWebhookFailed(webhookId: number, reason: string, claimToken: string) {
  await databasePool.query(
    `UPDATE "BillingWebhookEvent" SET status = 'FAILED', "lastError" = $2 WHERE id = $1 AND status <> 'PROCESSED' AND "lastError" = $3`,
    [webhookId, reason, claimToken],
  );
}

async function markUnmatchedWebhook(webhookId: number, payment: AsaasPayment, eventType: string, claimToken: string) {
  const paymentId = nonEmptyString(payment.id);
  const qrCodeId = nonEmptyString(payment.pixQrCodeId);
  const externalReference = nonEmptyString(payment.externalReference);
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const hook = await client.query<{ status: string; lastError: string | null }>(`SELECT status, "lastError" FROM "BillingWebhookEvent" WHERE id = $1 FOR UPDATE`, [webhookId]);
    if (hook.rows[0]?.status === "PROCESSED") { await client.query("COMMIT"); return; }
    if (hook.rows[0]?.lastError !== claimToken) throw new Error("webhook_claim_lost");
    await client.query(
      `UPDATE "BillingWebhookEvent"
       SET status = 'FAILED', "lastError" = 'unmatched_payment', "providerEventType" = $2,
           "providerPaymentId" = $3, "providerQrCodeId" = $4, "externalReference" = $5
       WHERE id = $1 AND "lastError" = $6`,
      [webhookId, eventType, paymentId, qrCodeId, externalReference, claimToken],
    );
    if (!hook.rowCount) throw new Error("webhook_claim_lost");
    await client.query(
      `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", action, reason, "afterState")
       VALUES ('SYSTEM','ASAAS_UNMATCHED_PAYMENT','UNMATCHED_PAYMENT',$1::jsonb)`,
      [JSON.stringify({ webhookEventId: webhookId, paymentId, pixQrCodeId: qrCodeId, eventType })],
    );
    await client.query("COMMIT");
    return null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

async function locatePaymentOrder(payment: AsaasPayment, webhookPayment: AsaasPayment | undefined) {
  const paymentId = nonEmptyString(payment.id);
  const checkoutSession = nonEmptyString(payment.checkoutSession) ?? nonEmptyString(webhookPayment?.checkoutSession);
  if (paymentId) {
    const byPayment = await databasePool.query<{ id: string; guildId: string }>(
      `SELECT id, "guildId" FROM "BillingPaymentOrder" WHERE "providerPaymentId" = $1`, [paymentId],
    );
    if (byPayment.rowCount) return { ...byPayment.rows[0], matchedByQr: false };
  }
  if (checkoutSession) {
    const byCheckout = await databasePool.query<{ id: string; guildId: string }>(
      `SELECT id, "guildId" FROM "BillingPaymentOrder" WHERE "providerCheckoutId" = $1`, [checkoutSession],
    );
    if (byCheckout.rowCount) return { ...byCheckout.rows[0], matchedByQr: false };
  }
  const providerQrCodeId = nonEmptyString(payment.pixQrCodeId);
  const webhookQrCodeId = nonEmptyString(webhookPayment?.pixQrCodeId);
  const externalReference = nonEmptyString(payment.externalReference);
  const candidateQrCodeId = providerQrCodeId ?? webhookQrCodeId;
  if (candidateQrCodeId) {
    const byQr = await databasePool.query<{ id: string; guildId: string }>(
      `SELECT id, "guildId" FROM "BillingPaymentOrder" WHERE "providerQrCodeId" = $1`,
      [candidateQrCodeId],
    );
    if (byQr.rowCount) return { ...byQr.rows[0], matchedByQr: true };
  }
  if (externalReference) {
    const byReference = await databasePool.query<{ id: string; guildId: string }>(
      `SELECT id, "guildId" FROM "BillingPaymentOrder" WHERE id = $1`,
      [externalReference],
    );
    if (byReference.rowCount) return { ...byReference.rows[0], matchedByQr: false };
  }
  return null;
}

async function createRecurringRenewalOrder(payment: AsaasPayment): Promise<{ id: string; guildId: string; matchedByQr: false } | null> {
  const paymentId = nonEmptyString(payment.id);
  const providerSubscriptionId = nonEmptyString(payment.subscription);
  if (!paymentId || !providerSubscriptionId || payment.billingType !== "CREDIT_CARD" || payment.deleted === true) return null;
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const identity = await client.query<{ guildId: string }>(
      `SELECT "guildId" FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1`, [providerSubscriptionId],
    );
    if (!identity.rows[0]) { await client.query("ROLLBACK"); return null; }
    await lockGuildBilling(client, identity.rows[0].guildId);
    const found = await client.query<{ id: number; guildId: string; createdByDiscordUserId: string | null; externalSubscriptionId: string | null; currentPeriodEnd: Date | null; status: string; cancelAtPeriodEnd: boolean; metadata: Record<string, unknown> | null }>(
      `SELECT id, "guildId", "createdByDiscordUserId", "externalSubscriptionId", "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd", status, "cancelAtPeriodEnd", metadata
       FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1 FOR UPDATE`, [providerSubscriptionId],
    );
    const subscription = found.rows[0];
    if (!subscription || subscription.guildId !== identity.rows[0].guildId || subscription.metadata?.recurring !== true || !subscription.createdByDiscordUserId ||
      subscription.metadata?.environment !== config().environment || !["ACTIVE", "EXPIRED", "PAST_DUE"].includes(subscription.status) ||
      subscription.metadata?.state === "AWAITING_FIRST_PAYMENT" ||
      subscription.cancelAtPeriodEnd === true || (subscription.metadata?.cancellation as Record<string, unknown> | undefined)?.status === "CONFIRMED") {
      await client.query("ROLLBACK");
      return null;
    }
    const durationMonths = Number(subscription.metadata.durationMonths);
    const amountCents = Number(subscription.metadata.amountCents);
    if (![1, 6, 12].includes(durationMonths) || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
      await client.query("ROLLBACK");
      return null;
    }
    const existing = await client.query<{ id: string }>(`SELECT id FROM "BillingPaymentOrder" WHERE "providerPaymentId" = $1`, [paymentId]);
    if (existing.rowCount) {
      await client.query("COMMIT");
      return { id: existing.rows[0].id, guildId: subscription.guildId, matchedByQr: false };
    }
    const id = randomUUID();
    const providerPeriod = periodEndForAsaasCharge(payment.dueDate, durationMonths);
    const endAt = providerPeriod?.end ?? new Date(Date.now() + CARD_CHECKOUT_VALIDITY_MINUTES * 60_000);
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO "BillingPaymentOrder" (id, "guildId", "discordUserId", "durationMonths", "amountCents", "paymentMethod", environment, status, "subscriptionId", "providerPaymentId", "providerConfirmedAt", "expiresAt", "paidAt", "updatedAt")
       VALUES ($1,$2,$3,$4,$5,'CREDIT_CARD',$6,'PENDING',$7,$8,NULL,$9,NULL,NOW()) RETURNING id`,
      [id, subscription.guildId, subscription.createdByDiscordUserId, durationMonths, amountCents, config().environment, subscription.id, paymentId, endAt],
    );
    await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata) VALUES ('SYSTEM',$1,'ASAAS_RENEWAL_ORDER_CREATED','RECURRING_PAYMENT',$2::jsonb,$3::jsonb)`, [subscription.guildId, JSON.stringify({ orderId: inserted.rows[0].id, subscriptionId: subscription.id, status: "PENDING" }), JSON.stringify({ providerPaymentId: paymentId, amountCents, durationMonths })]);
    await client.query("COMMIT");
    return { id: inserted.rows[0].id, guildId: subscription.guildId, matchedByQr: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

async function locateKnownRecurringPaymentOrder(payment: AsaasPayment): Promise<{ id: string; guildId: string; matchedByQr: false } | null> {
  const paymentId = nonEmptyString(payment.id);
  const subscriptionId = nonEmptyString(payment.subscription);
  if (!paymentId || !subscriptionId) return null;
  const result = await databasePool.query<{ id: string; guildId: string }>(
    `SELECT p.id, p."guildId" FROM "BillingPaymentOrder" p
     JOIN "BillingSubscription" s ON s.id = p."subscriptionId"
     WHERE p."providerPaymentId" = $1 AND p."paymentMethod" = 'CREDIT_CARD'
       AND s.provider = 'ASAAS' AND s."externalSubscriptionId" = $2
       AND s.metadata->>'recurring' = 'true'
     LIMIT 1`, [paymentId, subscriptionId],
  );
  return result.rows[0] ? { ...result.rows[0], matchedByQr: false } : null;
}

async function updateWebhookCorrelation(
  client: { query: typeof databasePool.query },
  webhookId: number,
  orderId: string,
  eventType: string,
  payment: AsaasPayment,
  eventAt: Date | null,
  claimToken: string,
) {
  const updated = await client.query(
    `UPDATE "BillingWebhookEvent"
     SET "paymentOrderId" = $2, "providerEventType" = $3, "providerPaymentId" = $4,
         "providerQrCodeId" = $5, "externalReference" = $6, "providerEventAt" = $7,
         status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL
     WHERE id = $1 AND "lastError" = $8`,
    [webhookId, orderId, eventType, nonEmptyString(payment.id), nonEmptyString(payment.pixQrCodeId), nonEmptyString(payment.externalReference), eventAt, claimToken],
  );
  if (!updated.rowCount) throw new Error("webhook_claim_lost");
}

async function stageWebhookCorrelation(
  client: { query: typeof databasePool.query },
  webhookId: number,
  orderId: string,
  eventType: string,
  payment: AsaasPayment,
  eventAt: Date | null,
  claimToken: string,
) {
  const updated = await client.query(
    `UPDATE "BillingWebhookEvent"
     SET "paymentOrderId" = $2, "providerEventType" = $3, "providerPaymentId" = $4,
         "providerQrCodeId" = $5, "externalReference" = $6, "providerEventAt" = $7
     WHERE id = $1 AND "lastError" = $8`,
    [webhookId, orderId, eventType, nonEmptyString(payment.id), nonEmptyString(payment.pixQrCodeId), nonEmptyString(payment.externalReference), eventAt, claimToken],
  );
  if (!updated.rowCount) throw new Error("webhook_claim_lost");
}

async function markCorrelatedWebhookFailed(
  client: { query: typeof databasePool.query }, webhookId: number, orderId: string,
  eventType: string, payment: AsaasPayment, eventAt: Date | null, reason: string, claimToken: string,
) {
  const updated = await client.query(
    `UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3,
       "providerPaymentId" = $4, "providerQrCodeId" = $5, "externalReference" = $6,
       "providerEventAt" = $7, status = 'FAILED', "processedAt" = NULL, "lastError" = $8
     WHERE id = $1 AND "lastError" = $9`,
    [webhookId, orderId, eventType, nonEmptyString(payment.id), nonEmptyString(payment.pixQrCodeId), nonEmptyString(payment.externalReference), eventAt, reason, claimToken],
  );
  if (!updated.rowCount) throw new Error("webhook_claim_lost");
}

async function insertTimelineEntry(
  client: { query: typeof databasePool.query },
  input: {
    orderId: string;
    type: "WEBHOOK" | "ORDER_TRANSITION";
    eventType: string;
    webhookId: number;
    occurredAt: Date | null;
    fromStatus: string | null;
    toStatus: string | null;
    reason: string | null;
    reviewReasonSet?: boolean;
    refundReconciliationMismatch?: boolean;
  },
) {
  const existing = await client.query(
    `SELECT 1 FROM "BillingPaymentTimelineEntry"
     WHERE "paymentOrderId" = $1 AND "webhookEventId" = $2 AND type = $3
       AND "providerEventType" = $4 AND reason IS NOT DISTINCT FROM $5
     LIMIT 1`,
    [input.orderId, input.webhookId, input.type, input.eventType, input.reason],
  );
  if (existing.rowCount) return;
  await client.query(
    `INSERT INTO "BillingPaymentTimelineEntry"
       ("paymentOrderId", type, "occurredAt", "fromStatus", "toStatus", "providerEventType", reason, "webhookEventId", metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
    [input.orderId, input.type, input.occurredAt, input.fromStatus, input.toStatus, input.eventType, input.reason, input.webhookId, JSON.stringify({ source: "asaas_webhook", reviewReasonSet: input.reviewReasonSet, refundReconciliationMismatch: input.refundReconciliationMismatch })],
  );
}

async function recordReview(
  client: { query: typeof databasePool.query },
  input: {
    order: Order;
    webhookId: number;
    eventType: string;
    payment: AsaasPayment;
    eventAt: Date | null;
    reason: string;
    financialPaymentReceived: boolean;
    canAssociatePaymentId: boolean;
    claimToken: string;
    refundReconciliationMismatch?: boolean;
    timelineReason?: string;
  },
) {
  if (!VALID_PAYMENT_REVIEW_REASONS.has(input.reason)) throw new Error("invalid_payment_review_reason");
  const targetStatus = input.financialPaymentReceived && !["REFUNDED", "PARTIALLY_REFUNDED", "DISPUTED"].includes(input.order.status)
    ? "PAID"
    : input.order.status;
  const paymentId = nonEmptyString(input.payment.id);
  const previousStatus = input.order.status;
  const updateReview = !(input.order.reviewState === "OPEN" && input.order.reviewReason && input.order.reviewReason !== "REFUND_OR_DISPUTE");
  if (updateReview) {
    await client.query(
      `UPDATE "BillingPaymentOrder"
       SET status = $2,
           "paidAt" = CASE WHEN $3 THEN COALESCE("paidAt", NOW()) ELSE "paidAt" END,
           "providerPaymentId" = CASE WHEN $4 AND "providerPaymentId" IS NULL THEN $5 ELSE "providerPaymentId" END,
           "reviewState" = 'OPEN', "reviewReason" = $6,
           "reviewNotes" = COALESCE("reviewNotes", $7), "updatedAt" = NOW()
       WHERE id = $1`,
      [input.order.id, targetStatus, input.financialPaymentReceived, input.canAssociatePaymentId, paymentId, input.reason, input.reason],
    );
  } else {
    await client.query(
      `UPDATE "BillingPaymentOrder"
       SET status = $2,
           "paidAt" = CASE WHEN $3 THEN COALESCE("paidAt", NOW()) ELSE "paidAt" END,
           "providerPaymentId" = CASE WHEN $4 AND "providerPaymentId" IS NULL THEN $5 ELSE "providerPaymentId" END,
           "reviewState" = 'OPEN', "updatedAt" = NOW()
       WHERE id = $1`,
      [input.order.id, targetStatus, input.financialPaymentReceived, input.canAssociatePaymentId, paymentId],
    );
  }
  await updateWebhookCorrelation(client, input.webhookId, input.order.id, input.eventType, input.payment, input.eventAt, input.claimToken);
  await insertTimelineEntry(client, {
    orderId: input.order.id,
    type: "WEBHOOK",
    eventType: input.eventType,
    webhookId: input.webhookId,
    occurredAt: input.eventAt,
    fromStatus: previousStatus,
    toStatus: targetStatus,
    reason: input.timelineReason ?? input.reason,
    reviewReasonSet: updateReview,
    refundReconciliationMismatch: updateReview && input.refundReconciliationMismatch === true,
  });
  if (previousStatus !== targetStatus) {
    await insertTimelineEntry(client, {
      orderId: input.order.id,
      type: "ORDER_TRANSITION",
      eventType: input.eventType,
      webhookId: input.webhookId,
      occurredAt: input.eventAt,
      fromStatus: previousStatus,
      toStatus: targetStatus,
      reason: input.reason,
    });
  }
  await client.query(
    `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState")
     VALUES ('SYSTEM',$1,'ASAAS_PAYMENT_REQUIRES_REVIEW',$2,$3::jsonb)`,
    [input.order.guildId, input.reason, JSON.stringify({ orderId: input.order.id, paymentId, reviewState: "OPEN" })],
  );
}

async function reconcileRefundEntriesInner(
  client: { query: typeof databasePool.query }, order: Order, event: AsaasEvent, payment: AsaasPayment, webhookId: number | null, eventAt: Date | null,
) {
  const rawRefunds = payment.refunds;
  if (!Array.isArray(rawRefunds)) return { doneCents: null as bigint | null, mismatch: false };
  if (rawRefunds.length > 100 || rawRefunds.some((value) => !value || typeof value !== "object")) return { doneCents: null, mismatch: true };
  const refunds = rawRefunds as Record<string, unknown>[];
  const refundsWithoutId = refunds.filter((refund) => nonEmptyString(refund.id) === null);
  if (refundsWithoutId.length) {
    const refund = refunds.length === 1 ? refunds[0] : null;
    const amountCents = refund ? amountInCents(refund.value) : null;
    const paymentId = nonEmptyString(payment.id);
    const externalEventId = nonEmptyString(event.id);
    if (event.event !== "PAYMENT_REFUNDED" || refunds.length !== 1 || !refund ||
      nonEmptyString(refund.status)?.toUpperCase() !== "DONE" || amountCents !== order.amountCents ||
      !paymentId || !externalEventId || order.providerPaymentId !== paymentId) {
      return { doneCents: null, mismatch: true };
    }

    // Without a provider refund ID, only a single authoritative full refund is
    // safe to reconcile, and only when no local refund/reservation exists.
    const localRefunds = await client.query<{
      id: number;
      amountCents: number;
      status: string;
      providerRefundId: string | null;
      providerPaymentId: string | null;
      idempotencyKey: string;
      reason: string | null;
      completedAt: Date | null;
    }>(
      `SELECT id, "amountCents", status::text AS status, "providerRefundId", "providerPaymentId", "idempotencyKey", reason, "completedAt"
       FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 FOR UPDATE`, [order.id],
    );
    if (localRefunds.rowCount) {
      const priorExternalRefund = localRefunds.rowCount === 1 ? localRefunds.rows[0] : null;
      const isSameConfirmedExternalRefund = Boolean(priorExternalRefund && priorExternalRefund.status === "DONE" &&
        priorExternalRefund.amountCents === order.amountCents && priorExternalRefund.providerRefundId === null &&
        priorExternalRefund.providerPaymentId === paymentId && priorExternalRefund.idempotencyKey.startsWith("asaas-refund-no-id-v1:") &&
        priorExternalRefund.reason === "Asaas full refund confirmed without a refund ID" && priorExternalRefund.completedAt);
      return isSameConfirmedExternalRefund
        ? { doneCents: BigInt(amountCents), mismatch: false, externalRefundWithoutId: true, externalRefundAlreadyReconciled: true }
        : { doneCents: null, mismatch: true };
    }

    const stableIdentity = JSON.stringify({ version: 1, externalEventId, paymentId });
    const idempotencyKey = `asaas-refund-no-id-v1:${createHash("sha256").update(stableIdentity).digest("hex")}`;
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO "BillingPaymentRefund" ("paymentOrderId", "idempotencyKey", "amountCents", status, "providerRefundId", "providerPaymentId", reason, "requestedAt", "processedAt", "completedAt", "updatedAt")
       VALUES ($1,$2,$3,'DONE',NULL,$4,'Asaas full refund confirmed without a refund ID',NOW(),NOW(),COALESCE($5,NOW()),NOW())
       ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id`,
      [order.id, idempotencyKey, amountCents, paymentId, eventAt],
    );
    if (!inserted.rowCount) return { doneCents: null, mismatch: true };
    const refundId = inserted.rows[0].id;
    await client.query(
      `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", "providerEventType", reason, "actorDiscordUserId", "webhookEventId", "refundId", metadata)
       VALUES ($1,'REFUND',$2,$3,'REFUND_CONFIRMED_WITHOUT_PROVIDER_ID','SYSTEM',$4,$5,$6::jsonb)`,
      [order.id, eventAt, event.event, webhookId, refundId, JSON.stringify({ amountCents, providerPaymentId: paymentId, providerRefundIdUnavailable: true })],
    );
    await client.query(
      `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata)
       VALUES ('SYSTEM',$1,'ASAAS_REFUND_RECONCILED','REFUND_CONFIRMED_WITHOUT_PROVIDER_ID',$2::jsonb,$3::jsonb)`,
      [order.guildId, JSON.stringify({ orderId: order.id, refundId, status: "DONE" }), JSON.stringify({ amountCents, providerPaymentId: paymentId, providerRefundIdUnavailable: true })],
    );
    return { doneCents: BigInt(amountCents), mismatch: false, externalRefundWithoutId: true, externalRefundAlreadyReconciled: false };
  }
  const seenProviderIds = new Set<string>();
  for (const refund of refunds) {
    const amountCents = amountInCents(refund.value);
    const status = nonEmptyString(refund.status);
    if (!amountCents || amountCents <= 0 || !status) return { doneCents: null, mismatch: true };
    const providerRefundId = nonEmptyString(refund.id);
    if (providerRefundId) {
      if (seenProviderIds.has(providerRefundId)) return { doneCents: null, mismatch: true };
      seenProviderIds.add(providerRefundId);
      const collision = await client.query<{ paymentOrderId: string; amountCents: number; status: string }>(
        `SELECT "paymentOrderId", "amountCents", status::text AS status FROM "BillingPaymentRefund" WHERE "providerRefundId" = $1 FOR UPDATE`, [providerRefundId],
      );
      if (collision.rowCount && (collision.rows[0].paymentOrderId !== order.id || collision.rows[0].amountCents !== amountCents)) return { doneCents: null, mismatch: true };
    }
    const matching = providerRefundId
      ? await client.query<{ id: number; status: string }>(`SELECT id, status::text AS status FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND "providerRefundId" = $2 FOR UPDATE`, [order.id, providerRefundId])
      : { rows: [] as { id: number; status: string }[], rowCount: 0 };
    let refundId: number | null = matching.rowCount === 1 ? matching.rows[0].id : null;
    const previousStatus = refundId ? matching.rows[0].status : null;
    const remoteStatus = status.toUpperCase();
    const targetStatus: "PROCESSING" | "DONE" | "FAILED" | null = remoteStatus === "DONE" ? "DONE" : remoteStatus === "PENDING" ? "PROCESSING" : ["CANCELLED", "CANCELED", "FAILED"].includes(remoteStatus) ? "FAILED" : null;
    if (!targetStatus) return { doneCents: null, mismatch: true };
    if (event.event === "PAYMENT_REFUND_DENIED" && targetStatus === "FAILED" && (!providerRefundId || !refundId)) return { doneCents: null, mismatch: true };
    if (event.event === "PAYMENT_REFUND_DENIED" && targetStatus !== "FAILED") continue;
    if (!refundId && targetStatus === "DONE") {
      // An unidentified completion must not consume an active reservation.
      const active = await client.query(`SELECT id FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND status IN ('REQUESTED','PROCESSING') FOR UPDATE`, [order.id]);
      if (active.rowCount || !providerRefundId) return { doneCents: null, mismatch: true };
      const reserved = await client.query<{ cents: string }>(`SELECT COALESCE(SUM("amountCents"),0)::text AS cents FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND status IN ('REQUESTED','PROCESSING','DONE')`, [order.id]);
      if (BigInt(reserved.rows[0]?.cents ?? "0") + BigInt(amountCents) > BigInt(order.amountCents)) return { doneCents: null, mismatch: true };
      const externalKey = `asaas-refund:${providerRefundId}`;
      const inserted = await client.query<{ id: number }>(
        `INSERT INTO "BillingPaymentRefund" ("paymentOrderId", "idempotencyKey", "amountCents", status, "providerRefundId", "providerPaymentId", reason, "requestedAt", "processedAt", "completedAt", "updatedAt")
         VALUES ($1,$2,$3,'DONE',$4,$5,'Asaas refund reconciled from webhook',NOW(),NOW(),COALESCE($6,NOW()),NOW()) ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id`,
        [order.id, externalKey, amountCents, providerRefundId, nonEmptyString(payment.id), eventAt],
      );
      if (inserted.rowCount) {
        refundId = inserted.rows[0].id;
        await client.query(
          `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", "providerEventType", reason, "actorDiscordUserId", "webhookEventId", "refundId", metadata)
           VALUES ($1,'REFUND',$2,$3,'REFUND_CONFIRMED','SYSTEM',$4,$5,$6::jsonb)`,
          [order.id, eventAt, event.event, webhookId, refundId, JSON.stringify({ amountCents, providerPaymentId: nonEmptyString(payment.id), providerRefundId })],
        );
        await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata) VALUES ('SYSTEM',$1,'ASAAS_REFUND_RECONCILED','REFUND_CONFIRMED',$2::jsonb,$3::jsonb)`, [order.guildId, JSON.stringify({ orderId: order.id, refundId, status: "DONE" }), JSON.stringify({ amountCents, providerPaymentId: nonEmptyString(payment.id), providerRefundId })]);
      }
      continue;
    }
    if (!refundId || (previousStatus === "DONE" && targetStatus !== "DONE")) continue;
    if (previousStatus === targetStatus && !providerRefundId) continue;
    const updated = await client.query<{ id: number }>(
      `UPDATE "BillingPaymentRefund" SET status = $2::"BillingPaymentRefundStatus", "providerRefundId" = COALESCE("providerRefundId",$3),
         "processedAt" = CASE WHEN $2 IN ('PROCESSING','DONE') THEN COALESCE("processedAt",NOW()) ELSE "processedAt" END,
         "completedAt" = CASE WHEN $2 = 'DONE' THEN COALESCE($4,NOW()) ELSE "completedAt" END,
         "failedAt" = CASE WHEN $2 = 'FAILED' THEN NOW() ELSE "failedAt" END, "updatedAt" = NOW()
       WHERE id = $1 AND status <> 'DONE' RETURNING id`,
      [refundId, targetStatus, providerRefundId, eventAt],
    );
    if (updated.rowCount) {
      const timelineReason = targetStatus === "DONE" ? "REFUND_CONFIRMED" : targetStatus === "PROCESSING" ? "REFUND_PROVIDER_PROCESSING" : "REFUND_PROVIDER_FAILED";
      await client.query(
        `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", "providerEventType", reason, "actorDiscordUserId", "webhookEventId", "refundId", metadata)
         VALUES ($1,'REFUND',$2,$3,$4,'SYSTEM',$5,$6,$7::jsonb)`,
        [order.id, eventAt, event.event, timelineReason, webhookId, refundId, JSON.stringify({ amountCents, providerPaymentId: nonEmptyString(payment.id), providerRefundId })],
      );
      await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata) VALUES ('SYSTEM',$1,'ASAAS_REFUND_RECONCILED',$2,$3::jsonb,$4::jsonb)`, [order.guildId, timelineReason, JSON.stringify({ orderId: order.id, refundId, status: targetStatus }), JSON.stringify({ amountCents, providerPaymentId: nonEmptyString(payment.id), providerRefundId })]);
    }
  }
  const totals = await client.query<{ doneCents: string }>(`SELECT COALESCE(SUM("amountCents") FILTER (WHERE status = 'DONE'),0)::text AS "doneCents" FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND "providerPaymentId" = $2`, [order.id, nonEmptyString(payment.id)]);
  return { doneCents: BigInt(totals.rows[0]?.doneCents ?? "0"), mismatch: false };
}

// Keep all refund writes provisional until the complete list and total pass validation.
async function reconcileRefundEntries(
  client: { query: typeof databasePool.query }, order: Order, event: AsaasEvent, payment: AsaasPayment, webhookId: number | null, eventAt: Date | null,
  expectedStatus?: "REFUNDED" | "PARTIALLY_REFUNDED",
): Promise<{ doneCents: bigint | null; mismatch: boolean; externalRefundWithoutId?: boolean; externalRefundAlreadyReconciled?: boolean }> {
  await client.query("SAVEPOINT refund_reconciliation");
  try {
    const result = await reconcileRefundEntriesInner(client, order, event, payment, webhookId, eventAt);
    const invalidTotal = expectedStatus && (result.doneCents === null || result.doneCents <= BigInt(0) || result.doneCents > BigInt(order.amountCents) || (expectedStatus === "REFUNDED" && result.doneCents !== BigInt(order.amountCents)));
    const mismatch = result.mismatch || Boolean(invalidTotal) || (event.event === "PAYMENT_REFUND_DENIED" && !Array.isArray(payment.refunds));
    if (mismatch) await client.query("ROLLBACK TO SAVEPOINT refund_reconciliation");
    await client.query("RELEASE SAVEPOINT refund_reconciliation");
    return mismatch ? { doneCents: null, mismatch: true } : result;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT refund_reconciliation");
    await client.query("RELEASE SAVEPOINT refund_reconciliation");
    throw error;
  }
}

function refundFinancialStatus(previousStatus: string, doneCents: bigint, amountCents: number) {
  if (previousStatus === "REFUNDED" || previousStatus === "DISPUTED") return previousStatus;
  return doneCents === BigInt(amountCents) ? "REFUNDED" : "PARTIALLY_REFUNDED";
}

async function canReplaceWithRefundReview(client: { query: typeof databasePool.query }, order: Order): Promise<boolean> {
  if (order.reviewState !== "OPEN" || !order.reviewReason || order.reviewReason === "REFUND_OR_DISPUTE") return true;
  if (order.reviewReason !== "PAYMENT_MISMATCH") return false;
  // Legacy mismatches have no reliable provenance and remain for manual review.
  const latest = await client.query<{ reason: string; metadata: { refundReconciliationMismatch?: boolean } | null }>(
    `SELECT reason, metadata FROM "BillingPaymentTimelineEntry" WHERE "paymentOrderId" = $1 AND type = 'WEBHOOK' AND metadata ? 'reviewReasonSet' ORDER BY id DESC LIMIT 1`, [order.id],
  );
  return latest.rows[0]?.reason === "PAYMENT_MISMATCH" && latest.rows[0]?.metadata?.refundReconciliationMismatch === true;
}

async function updateRefundOrderStatus(client: { query: typeof databasePool.query }, orderId: string, status: string, updateReview: boolean) {
  if (updateReview) {
    await client.query(
      `UPDATE "BillingPaymentOrder" SET status = $2, "reviewState" = 'OPEN', "reviewReason" = 'REFUND_OR_DISPUTE',
         "reviewNotes" = 'REFUND_OR_DISPUTE', "updatedAt" = NOW() WHERE id = $1`,
      [orderId, status],
    );
  } else {
    await client.query(`UPDATE "BillingPaymentOrder" SET status = $2, "updatedAt" = NOW() WHERE id = $1`, [orderId, status]);
  }
}

async function associateAndReconcileRefund(
  request: { id: number; orderId: string; guildId: string; environment: string; providerPaymentId: string; amountCents: number },
  providerRefundId: string, payment: AsaasPayment,
): Promise<string | null> {
  const entries = Array.isArray(payment?.refunds) ? payment.refunds : [];
  const exact = entries.filter((entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry) && nonEmptyString((entry as Record<string, unknown>).id) === providerRefundId);
  if (nonEmptyString(payment?.id) !== request.providerPaymentId || exact.length !== 1 || amountInCents(exact[0].value) !== request.amountCents) return null;
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, request.guildId);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-payment:${request.providerPaymentId}`]);
    const selected = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [request.orderId]);
    const order = selected.rows[0];
    const candidate = await client.query<{ status: string; providerRefundId: string | null }>(`SELECT status::text AS status, "providerRefundId" FROM "BillingPaymentRefund" WHERE id = $1 AND "paymentOrderId" = $2 AND "providerPaymentId" = $3 AND "amountCents" = $4 FOR UPDATE`, [request.id, request.orderId, request.providerPaymentId, request.amountCents]);
    const collisions = await client.query(`SELECT id FROM "BillingPaymentRefund" WHERE "providerRefundId" = $1 AND id <> $2 FOR UPDATE`, [providerRefundId, request.id]);
    if (!order || order.guildId !== request.guildId || order.providerPaymentId !== request.providerPaymentId || consistencyReviewReason({ event: "REFUND_RESPONSE" }, payment, order, request.environment) || candidate.rowCount !== 1 || candidate.rows[0].status !== "PROCESSING" || (candidate.rows[0].providerRefundId && candidate.rows[0].providerRefundId !== providerRefundId) || collisions.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query("SAVEPOINT refund_response");
    await client.query(`UPDATE "BillingPaymentRefund" SET "providerRefundId" = $2, "updatedAt" = NOW() WHERE id = $1`, [request.id, providerRefundId]);
    const responseAt = new Date();
    const remoteStatus = nonEmptyString(exact[0].status)?.toUpperCase();
    const providerStatus = nonEmptyString(payment.status)?.toUpperCase();
    const expectedStatus = remoteStatus === "DONE" && (providerStatus === "REFUNDED" || providerStatus === "PARTIALLY_REFUNDED") ? providerStatus : undefined;
    const result = await reconcileRefundEntries(client, order, { event: "REFUND_RESPONSE" }, payment, null, responseAt, expectedStatus);
    if (result.mismatch || (remoteStatus === "DONE" && (!expectedStatus || result.doneCents === null || !["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "DISPUTED"].includes(order.status)))) {
      await client.query("ROLLBACK TO SAVEPOINT refund_response");
      await client.query("RELEASE SAVEPOINT refund_response");
      await client.query("COMMIT");
      return null;
    }
    if (remoteStatus === "DONE" && result.doneCents !== null) {
      const nextStatus = refundFinancialStatus(order.status, result.doneCents, order.amountCents);
      const updateReview = await canReplaceWithRefundReview(client, order);
      await updateRefundOrderStatus(client, order.id, nextStatus, updateReview);
      if (order.status !== nextStatus || (updateReview && (order.reviewReason !== "REFUND_OR_DISPUTE" || order.reviewState !== "OPEN"))) {
        await client.query(`INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", "fromStatus", "toStatus", "providerEventType", reason, "actorDiscordUserId", "refundId", metadata) VALUES ($1,'ORDER_TRANSITION',$2,$3,$4,'REFUND_RESPONSE','REFUND_OR_DISPUTE','SYSTEM',$5,$6::jsonb)`, [order.id, responseAt, order.status, nextStatus, request.id, JSON.stringify({ source: "asaas_refund_response" })]);
        await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_PAYMENT_REQUIRES_REVIEW','REFUND_RESPONSE',$2::jsonb)`, [order.guildId, JSON.stringify({ orderId: order.id, paymentId: request.providerPaymentId, status: nextStatus, accessRevoked: false })]);
      }
    }
    const finalRefund = await client.query<{ status: string }>(`SELECT status::text AS status FROM "BillingPaymentRefund" WHERE id = $1`, [request.id]);
    await client.query("RELEASE SAVEPOINT refund_response");
    await client.query(`INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", reason, "actorDiscordUserId", "refundId", metadata) VALUES ($1,'REFUND',NOW(),'REFUND_PROVIDER_CORRELATED','SYSTEM',$2,$3::jsonb)`, [request.orderId, request.id, JSON.stringify({ providerRefundId, providerPaymentId: request.providerPaymentId, amountCents: request.amountCents })]);
    await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata) VALUES ('SYSTEM',$1,'ASAAS_REFUND_SUBMISSION','REFUND_PROVIDER_CORRELATED',$2::jsonb,$3::jsonb)`, [request.guildId, JSON.stringify({ orderId: request.orderId, refundId: request.id }), JSON.stringify({ providerRefundId, providerPaymentId: request.providerPaymentId })]);
    await client.query("COMMIT");
    return finalRefund.rows[0]?.status ?? null;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

function isRefundOrDisputeEvent(eventType: string) {
  return eventType === "PAYMENT_REFUND_IN_PROGRESS" || eventType === "PAYMENT_REFUNDED" ||
    eventType === "PAYMENT_PARTIALLY_REFUNDED" || eventType === "PAYMENT_REFUND_DENIED" ||
    eventType.startsWith("PAYMENT_CHARGEBACK_");
}

function consistencyReviewReason(event: AsaasEvent, payment: AsaasPayment, order: Order, environment: string, allowMissingAuthoritativeQr = false, providerSubscription: AsaasSubscription | null = null): string | null {
  if (amountInCents(payment.value) !== order.amountCents) return "AMOUNT_MISMATCH";
  if (order.paymentMethod === "CREDIT_CARD") {
    const checkoutSession = nonEmptyString(payment.checkoutSession);
    const webhookCheckoutSession = nonEmptyString(event.payment?.checkoutSession);
    const paymentReference = nonEmptyString(payment.externalReference);
    const webhookReference = nonEmptyString(event.payment?.externalReference);
    const recurringMatches = order.subscriptionId !== null && (
      (order.providerSubscriptionId !== null && nonEmptyString(payment.subscription) === order.providerSubscriptionId) ||
      (order.providerSubscriptionState === "AWAITING_FIRST_PAYMENT" && providerSubscription !== null &&
        nonEmptyString(providerSubscription.id) === nonEmptyString(payment.subscription))
    );
    const checkoutMatches = recurringMatches || (order.providerCheckoutId !== null && (checkoutSession === order.providerCheckoutId ||
      (allowMissingAuthoritativeQr && checkoutSession === null && nonEmptyString(payment.id) === order.providerPaymentId)));
    if (order.environment !== environment || payment.billingType !== "CREDIT_CARD" || payment.deleted === true ||
      !checkoutMatches ||
      (webhookCheckoutSession !== null && webhookCheckoutSession !== checkoutSession) ||
      (!recurringMatches && paymentReference !== null && paymentReference !== order.id) ||
      (!recurringMatches && webhookReference !== null && webhookReference !== paymentReference)) return "PAYMENT_MISMATCH";
    if (nonEmptyString(payment.subscription)) {
      const expectedCycle = order.durationMonths === 1 ? "MONTHLY" : order.durationMonths === 6 ? "SEMIANNUALLY" : order.durationMonths === 12 ? "YEARLY" : null;
      const providerSubscriptionStatus = providerSubscription ? nonEmptyString(providerSubscription.status) : null;
      const validSubscriptionStatus = isRefundOrDisputeEvent(event.event)
        ? ["ACTIVE", "INACTIVE"].includes(providerSubscriptionStatus ?? "")
        : providerSubscriptionStatus === "ACTIVE";
      if (!expectedCycle || !providerSubscription || nonEmptyString(providerSubscription.id) !== nonEmptyString(payment.subscription) ||
        nonEmptyString(providerSubscription.cycle) !== expectedCycle || amountInCents(providerSubscription.value) !== order.amountCents ||
        !validSubscriptionStatus) return "PAYMENT_MISMATCH";
    }
    return null;
  }
  const paymentQrCodeId = nonEmptyString(payment.pixQrCodeId);
  const webhookQrCodeId = nonEmptyString(event.payment?.pixQrCodeId);
  const paymentReference = nonEmptyString(payment.externalReference);
  const webhookReference = nonEmptyString(event.payment?.externalReference);
  const qrMismatch = allowMissingAuthoritativeQr
    ? (paymentQrCodeId !== null && paymentQrCodeId !== order.providerQrCodeId) ||
      (webhookQrCodeId !== null && webhookQrCodeId !== order.providerQrCodeId)
    : (order.providerQrCodeId !== null && paymentQrCodeId !== order.providerQrCodeId) ||
      (webhookQrCodeId !== null && paymentQrCodeId !== webhookQrCodeId);
  if (order.environment !== environment || payment.billingType !== "PIX" || payment.deleted === true ||
    paymentReference !== order.id || (webhookReference !== null && webhookReference !== paymentReference) ||
    qrMismatch) return "PAYMENT_MISMATCH";
  return null;
}

async function processCorrelatedEvent(
  event: AsaasEvent,
  webhookId: number,
  payment: AsaasPayment,
  eventAt: Date | null,
  candidate: { id: string; guildId: string },
  claimToken: string,
  flexibleRetry: { qrCodeIdAdded: boolean; externalReferenceAdded: boolean } | null,
): Promise<string | null> {
  const incomingSubscriptionId = nonEmptyString(payment.subscription);
  let providerSubscription: AsaasSubscription | null = null;
  if (incomingSubscriptionId) {
    const providerState = await getAsaasSubscriptionState(incomingSubscriptionId);
    providerSubscription = providerState.subscription;
    if (!providerSubscription && isRefundOrDisputeEvent(event.event)) {
      const known = await databasePool.query<{ externalSubscriptionId: string | null; durationMonths: number; amountCents: number; checkoutOrderId: string | null }>(
        `SELECT s."externalSubscriptionId", p."durationMonths", p."amountCents", s.metadata->>'checkoutOrderId' AS "checkoutOrderId"
         FROM "BillingPaymentOrder" p JOIN "BillingSubscription" s ON s.id = p."subscriptionId"
         WHERE p.id = $1 AND p."providerPaymentId" = $2 AND s.provider = 'ASAAS' AND s.metadata->>'recurring' = 'true'`,
        [candidate.id, nonEmptyString(payment.id)],
      );
      const row = known.rows[0];
      if (row?.externalSubscriptionId === incomingSubscriptionId) {
        providerSubscription = {
          id: incomingSubscriptionId,
          status: "INACTIVE",
          cycle: row.durationMonths === 1 ? "MONTHLY" : row.durationMonths === 6 ? "SEMIANNUALLY" : "YEARLY",
          value: row.amountCents / 100,
          billingType: "CREDIT_CARD",
          externalReference: row.checkoutOrderId ?? candidate.id,
        };
      }
    }
  }
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const webhook = await client.query<{ status: string; lastError: string | null }>(`SELECT status, "lastError" FROM "BillingWebhookEvent" WHERE id = $1 FOR UPDATE`, [webhookId]);
    if (!webhook.rowCount || webhook.rows[0].status === "PROCESSED") { await client.query("COMMIT"); return null; }
    if (webhook.rows[0].lastError !== claimToken) throw new Error("webhook_claim_lost");
    await lockGuildBilling(client, candidate.guildId);
    const paymentId = nonEmptyString(payment.id);
    if (paymentId) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-payment:${paymentId}`]);
    const selected = await client.query<Order>(
      `SELECT p.*, s."externalSubscriptionId" AS "providerSubscriptionId", s.metadata->>'checkoutOrderId' AS "providerSubscriptionReference", s.metadata->>'state' AS "providerSubscriptionState"
       FROM "BillingPaymentOrder" p LEFT JOIN "BillingSubscription" s ON s.id = p."subscriptionId"
       WHERE p.id = $1 FOR UPDATE OF p`, [candidate.id],
    );
    if (!selected.rowCount || selected.rows[0].guildId !== candidate.guildId) throw new Error("payment_order_changed");
    const order = selected.rows[0];
    // Provider lookup above is outside the billing transaction to avoid
    // holding guild/order locks across a network call.
    const environment = config().environment;
    const consistencyReason = consistencyReviewReason(event, payment, order, environment, isRefundOrDisputeEvent(event.event), providerSubscription);
    const providerStatus = nonEmptyString(payment.status);
    if (event.event === "PAYMENT_RECEIVED" && providerStatus !== "RECEIVED") {
      await markCorrelatedWebhookFailed(client, webhookId, order.id, event.event, payment, eventAt, "payment_not_received", claimToken);
      await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "payment_not_received" });
      await client.query("COMMIT");
      return "payment_not_received";
    }
    if (event.event === "PAYMENT_CONFIRMED" && providerStatus !== "CONFIRMED" && providerStatus !== "RECEIVED") {
      await markCorrelatedWebhookFailed(client, webhookId, order.id, event.event, payment, eventAt, "payment_not_confirmed", claimToken);
      await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "payment_not_confirmed" });
      await client.query("COMMIT");
      return "payment_not_confirmed";
    }
    if (event.event === "CHECKOUT_PAID" && !["CONFIRMED", "RECEIVED"].includes(providerStatus ?? "")) {
      await markCorrelatedWebhookFailed(client, webhookId, order.id, event.event, payment, eventAt, "payment_not_confirmed", claimToken);
      await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "payment_not_confirmed" });
      await client.query("COMMIT");
      return "payment_not_confirmed";
    }
    if (event.event === "CHECKOUT_PAID" && (order.paymentMethod !== "CREDIT_CARD" || order.status === "CREATING" || !order.providerCheckoutId)) {
      throw new Error("payment_order_changed");
    }

    const paymentOwner = paymentId
      ? await client.query<{ id: string }>(`SELECT id FROM "BillingPaymentOrder" WHERE "providerPaymentId" = $1`, [paymentId])
      : { rows: [], rowCount: 0 };
    const paymentIdBelongsElsewhere = Boolean(paymentOwner.rowCount && paymentOwner.rows[0].id !== order.id);
    const differentPaymentAlreadyRecorded = Boolean(order.providerPaymentId && order.providerPaymentId !== paymentId);
    const duplicatePaymentId = paymentIdBelongsElsewhere || differentPaymentAlreadyRecorded;
    const canAssociatePaymentId = !paymentIdBelongsElsewhere && (!order.providerPaymentId || order.providerPaymentId === paymentId);

    if (order.providerSubscriptionState === "AWAITING_FIRST_PAYMENT" &&
      ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "CHECKOUT_PAID"].includes(event.event) && !incomingSubscriptionId) {
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }

    if (flexibleRetry && !consistencyReason && !duplicatePaymentId) {
      try {
        await client.query("SAVEPOINT flexible_webhook_retry_audit");
        await client.query(
          `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState")
           VALUES ('SYSTEM',$1,'ASAAS_WEBHOOK_RETRY','OPTIONAL_IDENTITY_ENRICHED',$2::jsonb)`,
          [order.guildId, JSON.stringify({ outcome: "RETRY_IDENTITY_ENRICHED", qrCodeIdAdded: flexibleRetry.qrCodeIdAdded, externalReferenceAdded: flexibleRetry.externalReferenceAdded })],
        );
        await client.query("RELEASE SAVEPOINT flexible_webhook_retry_audit");
      } catch {
        try {
          await client.query("ROLLBACK TO SAVEPOINT flexible_webhook_retry_audit");
          await client.query("RELEASE SAVEPOINT flexible_webhook_retry_audit");
        } catch { /* keep the webhook transaction independent of best-effort audit storage */ }
        console.error("Could not record the audit entry for a retried Asaas webhook.");
      }
    }

    if (event.event === "PAYMENT_CONFIRMED") {
      const reason = duplicatePaymentId ? "DUPLICATE_PAYMENT" : consistencyReason;
      if (reason) {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason, financialPaymentReceived: false, canAssociatePaymentId, claimToken });
      } else {
        await client.query(`UPDATE "BillingPaymentOrder" SET "providerPaymentId" = COALESCE("providerPaymentId", $2), "updatedAt" = NOW() WHERE id = $1`, [order.id, paymentId]);
        const confirmationAt = trustedProviderInstant(payment.confirmedDate) ?? eventAt;
        if (confirmationAt) {
          const effectiveConfirmedAt = order.providerConfirmedAt && order.providerConfirmedAt.getTime() < confirmationAt.getTime()
            ? order.providerConfirmedAt
            : confirmationAt;
          await client.query(`UPDATE "BillingPaymentOrder" SET "providerConfirmedAt" = $2, "updatedAt" = NOW() WHERE id = $1`, [order.id, effectiveConfirmedAt]);
        }
        if (order.paymentMethod === "CREDIT_CARD") {
          await stageWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
        } else {
          await updateWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
        }
        await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: confirmationAt, fromStatus: order.status, toStatus: order.status, reason: "PROVIDER_CONFIRMATION_EVIDENCE" });
        if (order.paymentMethod === "CREDIT_CARD") {
          // For a hosted card checkout, the authoritative payment read plus
          // the checkoutSession correlation is sufficient confirmation. Do
          // not require a separate CHECKOUT_PAID delivery to grant access.
          order.providerPaymentId = paymentId;
          if (confirmationAt && (!order.providerConfirmedAt || confirmationAt < order.providerConfirmedAt)) {
            order.providerConfirmedAt = confirmationAt;
          }
        }
      }
      if (reason || order.paymentMethod !== "CREDIT_CARD") {
        await client.query("COMMIT");
        return null;
      }
    }

    if (event.event === "PAYMENT_REFUND_IN_PROGRESS") {
      const reason = duplicatePaymentId ? "DUPLICATE_PAYMENT" : consistencyReason ?? (order.providerPaymentId !== paymentId ? "PAYMENT_MISMATCH" : "REFUND_OR_DISPUTE");
      if (reason !== "REFUND_OR_DISPUTE") {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason, financialPaymentReceived: false, canAssociatePaymentId, claimToken });
        await client.query("COMMIT");
        return null;
      }
      await stageWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
      const reconciliation = ["RECEIVED", "CONFIRMED", "PARTIALLY_REFUNDED", "REFUND_REQUESTED", "REFUND_IN_PROGRESS"].includes(providerStatus ?? "")
        ? await reconcileRefundEntries(client, order, event, payment, webhookId, eventAt)
        : { mismatch: true };
      if (reconciliation.mismatch) {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: false, canAssociatePaymentId, claimToken, refundReconciliationMismatch: true });
        await client.query("COMMIT");
        return null;
      }
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "REFUND_OR_DISPUTE", financialPaymentReceived: false, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }
    if (event.event === "PAYMENT_REFUND_DENIED") {
      const consistency = duplicatePaymentId ? "DUPLICATE_PAYMENT" : consistencyReason ?? (order.providerPaymentId !== paymentId ? "PAYMENT_MISMATCH" : null);
      if (consistency) {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: consistency, financialPaymentReceived: false, canAssociatePaymentId, claimToken });
        await client.query("COMMIT");
        return null;
      }
      // Only a confirmed failed entry with a previously associated ID is safe.
      await stageWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
      const reconciliation = await reconcileRefundEntries(client, order, event, payment, webhookId, eventAt);
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: reconciliation.mismatch ? "PAYMENT_MISMATCH" : "REFUND_OR_DISPUTE", financialPaymentReceived: false, canAssociatePaymentId, claimToken, refundReconciliationMismatch: reconciliation.mismatch });
      await client.query("COMMIT");
      return null;
    }
    if (event.event === "PAYMENT_REFUNDED" || event.event === "PAYMENT_PARTIALLY_REFUNDED" || event.event.startsWith("PAYMENT_CHARGEBACK_")) {
      const previousStatus = order.status;
      const expectedStatus = event.event === "PAYMENT_REFUNDED" ? "REFUNDED" : event.event === "PAYMENT_PARTIALLY_REFUNDED" ? "PARTIALLY_REFUNDED" : null;
      const authoritative = expectedStatus ? providerStatus === expectedStatus : typeof providerStatus === "string" && providerStatus.startsWith("CHARGEBACK_");
      const refundConsistency = duplicatePaymentId ? "DUPLICATE_PAYMENT" : order.providerPaymentId !== paymentId ? "PAYMENT_MISMATCH" : consistencyReason;
      if (refundConsistency || !authoritative || !["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "DISPUTED"].includes(order.status)) {
        const reason = refundConsistency ?? "PAYMENT_MISMATCH";
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason, financialPaymentReceived: false, canAssociatePaymentId, claimToken });
        await client.query("COMMIT");
        return null;
      }
      if (expectedStatus) await stageWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
      let reconciledDoneCents: bigint | null = null;
      let externalRefundWithoutId = false;
      let externalRefundAlreadyReconciled = false;
      if (expectedStatus) {
        const reconciliation = await reconcileRefundEntries(client, order, event, payment, webhookId, eventAt, expectedStatus);
        if (reconciliation.mismatch) {
          await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: false, canAssociatePaymentId, claimToken, refundReconciliationMismatch: true });
          await client.query("COMMIT");
          return null;
        }
        reconciledDoneCents = reconciliation.doneCents;
        externalRefundWithoutId = reconciliation.externalRefundWithoutId === true;
        externalRefundAlreadyReconciled = reconciliation.externalRefundAlreadyReconciled === true;
        if (reconciledDoneCents === null || reconciledDoneCents <= BigInt(0) || reconciledDoneCents > BigInt(order.amountCents) || (expectedStatus === "REFUNDED" && reconciledDoneCents !== BigInt(order.amountCents))) {
          await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "REFUND_OR_DISPUTE", financialPaymentReceived: false, canAssociatePaymentId, claimToken });
          await client.query("COMMIT");
          return null;
        }
      }
      // Refund/dispute events may arrive out of order. Keep terminal states and
      // never let a partial-refund notification regress a full refund.
      const nextStatus = expectedStatus && reconciledDoneCents !== null
        ? externalRefundWithoutId ? "REFUNDED" : refundFinancialStatus(previousStatus, reconciledDoneCents, order.amountCents)
        : previousStatus === "REFUNDED" || previousStatus === "DISPUTED" ? previousStatus : "DISPUTED";
      const updateReview = externalRefundAlreadyReconciled
        ? false
        : externalRefundWithoutId || await canReplaceWithRefundReview(client, order);
      await updateRefundOrderStatus(client, order.id, nextStatus, updateReview);
      await updateWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
      await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: previousStatus, toStatus: nextStatus, reason: "REFUND_OR_DISPUTE" });
      if (previousStatus !== nextStatus) await insertTimelineEntry(client, { orderId: order.id, type: "ORDER_TRANSITION", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: previousStatus, toStatus: nextStatus, reason: "REFUND_OR_DISPUTE" });
      if (externalRefundAlreadyReconciled) {
        await client.query(
          `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_REFUND_REPLAY_RECOGNIZED','EXTERNAL_FULL_REFUND_ALREADY_RECONCILED',$2::jsonb)`,
          [order.guildId, JSON.stringify({ orderId: order.id, status: nextStatus, reviewState: order.reviewState, reviewReason: order.reviewReason })],
        );
      } else {
        await client.query(
          `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_PAYMENT_REQUIRES_REVIEW',$2,$3::jsonb)`,
          [order.guildId, event.event, JSON.stringify({ orderId: order.id, paymentId, status: nextStatus, accessRevoked: false })],
        );
      }
      await client.query("COMMIT");
      return null;
    }

    const confirmedCardPayment = event.event === "PAYMENT_CONFIRMED" && order.paymentMethod === "CREDIT_CARD";
    if (event.event !== "PAYMENT_RECEIVED" && event.event !== "CHECKOUT_PAID" && !confirmedCardPayment) {
      await updateWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
      await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "UNHANDLED_PAYMENT_EVENT" });
      await client.query("COMMIT");
      return null;
    }

    // A repeated event for the same provider payment is an idempotent replay.
    if (order.providerPaymentId === paymentId && order.paidAt) {
      if (order.paymentMethod === "CREDIT_CARD" && !consistencyReason && !duplicatePaymentId) {
        const invoiceNumber = validatedInvoiceNumber(payment.invoiceNumber);
        if (invoiceNumber) {
          await client.query(
            `UPDATE "BillingPaymentOrder" SET "invoiceNumber" = COALESCE("invoiceNumber", $2), "updatedAt" = NOW() WHERE id = $1`,
            [order.id, invoiceNumber],
          );
        }
      }
      await updateWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
      await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "DUPLICATE_EVENT_ALREADY_PROCESSED" });
      await client.query("COMMIT");
      return null;
    }

    if (consistencyReason) {
      await recordReview(client, {
        order, webhookId, eventType: event.event, payment, eventAt, reason: consistencyReason, financialPaymentReceived: true, canAssociatePaymentId, claimToken,
      });
      await client.query("COMMIT");
      return null;
    }
    if (duplicatePaymentId) {
      await recordReview(client, {
        order, webhookId, eventType: event.event, payment, eventAt, reason: "DUPLICATE_PAYMENT", financialPaymentReceived: true, canAssociatePaymentId: false, claimToken,
      });
      await client.query("COMMIT");
      return null;
    }
    if (order.status === "EXPIRED") {
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAID_AFTER_EXPIRY", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }
    if (order.status === "PAID" || order.paidAt || order.status === "REVIEW" || order.reviewState === "OPEN") {
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: order.reviewReason ?? "MANUAL_REVIEW", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }
    if (order.status !== "PENDING") {
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }

    const expiry = effectiveExpiry(order);
    const providerPaidTimes = trustedPaymentTimes(payment, order.paymentMethod === "CREDIT_CARD" || event.event === "CHECKOUT_PAID" ? eventAt : null);
    const providerIndicatesLatePayment = providerPaidTimes.some((value) => value.getTime() > expiry.getTime());
    const receivedAfterExpiry = Date.now() > expiry.getTime();
    const confirmedBeforeExpiry = order.providerPaymentId === paymentId && order.providerConfirmedAt !== null && order.providerConfirmedAt.getTime() <= expiry.getTime();
    if (providerIndicatesLatePayment || (receivedAfterExpiry && (!confirmedBeforeExpiry || order.providerConfirmedAt!.getTime() > expiry.getTime()))) {
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAID_AFTER_EXPIRY", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }
    if (order.subscriptionId === null && await hasActivePremium(client, order.guildId)) {
      await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "ACTIVE_PREMIUM", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
      await client.query("COMMIT");
      return null;
    }

    const paidAt = trustedProviderInstant(payment.confirmedDate) ?? eventAt ?? new Date();
    const providerSubscriptionId = order.paymentMethod === "CREDIT_CARD" ? nonEmptyString(payment.subscription) : null;
    let subscriptionId = order.subscriptionId;
    const recurringPeriod = providerSubscriptionId ? periodEndForAsaasCharge(payment.dueDate, order.durationMonths) : null;
    if (subscriptionId !== null) {
      const subscription = await client.query<{ externalSubscriptionId: string | null; currentPeriodEnd: Date | null; guildId: string; metadata: Record<string, unknown> | null }>(
        `SELECT "externalSubscriptionId", "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd", "guildId", metadata
         FROM "BillingSubscription" WHERE id = $1 FOR UPDATE`, [subscriptionId],
      );
      const row = subscription.rows[0];
      const awaitingFirstPayment = row?.metadata?.state === "AWAITING_FIRST_PAYMENT";
      if (!row || row.guildId !== order.guildId || row.metadata?.recurring !== true ||
        Number(row.metadata.durationMonths) !== order.durationMonths || row.metadata.environment !== environment ||
        !providerSubscriptionId || !providerSubscription || !recurringPeriod ||
        (awaitingFirstPayment
          ? ![`checkout:${order.id}`, providerSubscriptionId].includes(row.externalSubscriptionId ?? "")
          : row.externalSubscriptionId !== providerSubscriptionId)) {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: true, canAssociatePaymentId: false, claimToken });
        await client.query("COMMIT");
        return null;
      }
      if (awaitingFirstPayment && await hasActivePremium(client, order.guildId)) {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "ACTIVE_PREMIUM", financialPaymentReceived: true, canAssociatePaymentId, claimToken });
        await client.query("COMMIT");
        return null;
      }
      const subscriptionCollision = await client.query<{ id: number }>(
        `SELECT id FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1 AND id <> $2`,
        [providerSubscriptionId, subscriptionId],
      );
      if (subscriptionCollision.rowCount) {
        await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: true, canAssociatePaymentId: false, claimToken });
        await client.query("COMMIT");
        return null;
      }
      if (awaitingFirstPayment) {
        await client.query(
          `UPDATE "BillingSubscription" SET "externalSubscriptionId" = $2, status = CASE WHEN $4::timestamp > (NOW() AT TIME ZONE 'UTC') THEN 'ACTIVE'::"BillingSubscriptionStatus" ELSE 'EXPIRED'::"BillingSubscriptionStatus" END,
             "currentPeriodStart" = $3, "currentPeriodEnd" = $4, metadata = jsonb_set(jsonb_set(COALESCE(metadata, '{}'::jsonb), '{state}', '"ACTIVE"'::jsonb, true), '{lastPayment}', $5::jsonb, true), "updatedAt" = NOW()
           WHERE id = $1`,
          [subscriptionId, providerSubscriptionId, utcTimestamp(recurringPeriod.start), utcTimestamp(recurringPeriod.end), JSON.stringify({ providerPaymentId: paymentId, dueDate: nonEmptyString(payment.dueDate) })],
        );
      } else if (recurringPeriod.end.getTime() > (row.currentPeriodEnd?.getTime() ?? 0)) {
        await client.query(
          `UPDATE "BillingSubscription" SET status = CASE WHEN $3::timestamp > (NOW() AT TIME ZONE 'UTC') THEN 'ACTIVE'::"BillingSubscriptionStatus" ELSE 'EXPIRED'::"BillingSubscriptionStatus" END,
             "currentPeriodStart" = $2, "currentPeriodEnd" = $3, "updatedAt" = NOW(), metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{lastPayment}', $4::jsonb, true) WHERE id = $1`,
          [subscriptionId, utcTimestamp(recurringPeriod.start), utcTimestamp(recurringPeriod.end), JSON.stringify({ providerPaymentId: paymentId, dueDate: nonEmptyString(payment.dueDate) })],
        );
      } else {
        await client.query(
          `UPDATE "BillingSubscription" SET "updatedAt" = NOW(), metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{lastPayment}', $2::jsonb, true) WHERE id = $1`,
          [subscriptionId, JSON.stringify({ providerPaymentId: paymentId, dueDate: nonEmptyString(payment.dueDate), periodAlreadyCovered: true })],
        );
      }
    } else {
      const currentPeriodStart = paidAt;
      const currentPeriodEnd = addUtcMonths(currentPeriodStart, order.durationMonths);
      const durationDays = Math.round((currentPeriodEnd.getTime() - currentPeriodStart.getTime()) / 86_400_000);
      if (providerSubscriptionId) {
        // A pre-recurring legacy checkout can still confirm as a subscription.
        // It must carry a provider subscription ID and due date before granting access.
        if (!providerSubscription || !recurringPeriod) {
          await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: true, canAssociatePaymentId: false, claimToken });
          await client.query("COMMIT");
          return null;
        }
        const existingSubscription = await client.query<{ id: number; guildId: string; metadata: Record<string, unknown> | null }>(
          `SELECT id, "guildId", metadata FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1 FOR UPDATE`, [providerSubscriptionId],
        );
        if (existingSubscription.rowCount && (existingSubscription.rows[0].guildId !== order.guildId ||
          existingSubscription.rows[0].metadata?.environment !== environment || Number(existingSubscription.rows[0].metadata?.durationMonths) !== order.durationMonths)) {
          await recordReview(client, { order, webhookId, eventType: event.event, payment, eventAt, reason: "PAYMENT_MISMATCH", financialPaymentReceived: true, canAssociatePaymentId: false, claimToken });
          await client.query("COMMIT");
          return null;
        }
        const effectiveEnd = existingSubscription.rowCount ? await client.query<{ currentPeriodEnd: Date | null }>(`SELECT "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd" FROM "BillingSubscription" WHERE id = $1`, [existingSubscription.rows[0].id]) : null;
        if (existingSubscription.rowCount) {
          subscriptionId = existingSubscription.rows[0].id;
          if (recurringPeriod.end.getTime() > (effectiveEnd?.rows[0]?.currentPeriodEnd?.getTime() ?? 0)) {
            await client.query(`UPDATE "BillingSubscription" SET "currentPeriodStart" = $2, "currentPeriodEnd" = $3, status = CASE WHEN $3::timestamp > (NOW() AT TIME ZONE 'UTC') THEN 'ACTIVE'::"BillingSubscriptionStatus" ELSE 'EXPIRED'::"BillingSubscriptionStatus" END, "updatedAt" = NOW() WHERE id = $1`, [subscriptionId, utcTimestamp(recurringPeriod.start), utcTimestamp(recurringPeriod.end)]);
          }
        } else {
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", metadata, "updatedAt")
             VALUES ($1,'BUNDLE','ASAAS',CASE WHEN $5::timestamp > (NOW() AT TIME ZONE 'UTC') THEN 'ACTIVE'::"BillingSubscriptionStatus" ELSE 'EXPIRED'::"BillingSubscriptionStatus" END,$2,$3,$5,$4,$6::jsonb,NOW()) RETURNING id`,
            [order.guildId, providerSubscriptionId, utcTimestamp(recurringPeriod.start), order.discordUserId, utcTimestamp(recurringPeriod.end),
              JSON.stringify({ recurring: true, environment, orderId: order.id, checkoutOrderId: order.id, durationMonths: order.durationMonths, amountCents: order.amountCents, cycle: order.durationMonths === 1 ? "MONTHLY" : order.durationMonths === 6 ? "SEMIANNUALLY" : "YEARLY", providerPaymentId: paymentId })],
          );
          subscriptionId = inserted.rows[0].id;
        }
      } else {
        // Preserve old detached card/Pix payments that predate recurring Checkout.
        const inserted = await client.query<{ id: number }>(
          `INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", metadata, "updatedAt")
           VALUES ($1,'BUNDLE','ASAAS','ACTIVE',$2,$3,$4,$5,$6::jsonb,NOW()) RETURNING id`,
          [order.guildId, `payment:${order.id}`, utcTimestamp(currentPeriodStart), utcTimestamp(currentPeriodEnd), order.discordUserId, JSON.stringify({ recurring: false, orderId: order.id, paymentId, durationMonths: order.durationMonths, durationDays })],
        );
        subscriptionId = inserted.rows[0].id;
      }
    }
    await client.query(
      `UPDATE "BillingPaymentOrder" SET status = 'PAID', "providerPaymentId" = $2, "invoiceNumber" = CASE WHEN $4::text IS NULL THEN "invoiceNumber" ELSE $4 END, "subscriptionId" = $3, "paidAt" = NOW(), "updatedAt" = NOW() WHERE id = $1`,
      [order.id, paymentId, subscriptionId, order.paymentMethod === "CREDIT_CARD" ? validatedInvoiceNumber(payment.invoiceNumber) : null],
    );
    await updateWebhookCorrelation(client, webhookId, order.id, event.event, payment, eventAt, claimToken);
    const paidReason = event.event === "CHECKOUT_PAID" ? "CHECKOUT_PAID" : confirmedCardPayment ? "PAYMENT_CONFIRMED" : "PAYMENT_RECEIVED";
    await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: "PAID", reason: paidReason });
    await insertTimelineEntry(client, { orderId: order.id, type: "ORDER_TRANSITION", eventType: event.event, webhookId, occurredAt: eventAt, fromStatus: order.status, toStatus: "PAID", reason: paidReason });
    await client.query(
      `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_ORDER_STATUS','PAID',$2::jsonb)`,
      [order.guildId, JSON.stringify({ orderId: order.id, paymentId, status: "PAID" })],
    );
    await client.query("COMMIT");
    return null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

function safeFailureCode(error: unknown) {
  const allowed = new Set(["invalid_event", "missing_payment_id", "payment_identity_mismatch", "payment_not_received", "payment_not_confirmed", "unmatched_payment", "duplicate_event_conflict", "payment_order_changed", "provider_payment_invalid", "subscription_cancellation_uncertain"]);
  if (error instanceof Error && allowed.has(error.message)) return error.message;
  return "processing_failed";
}

function paymentStatusCategory(value: unknown): string {
  const status = nonEmptyString(value)?.toUpperCase();
  if (!status) return "MISSING";
  const knownStatuses = new Set([
    "PENDING", "CONFIRMED", "RECEIVED", "OVERDUE", "REFUNDED", "REFUND_REQUESTED",
    "CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE", "AWAITING_CHARGEBACK_REVERSAL",
    "DUNNING_REQUESTED", "AWAITING_RISK_ANALYSIS", "DELETED",
  ]);
  return knownStatuses.has(status) ? status : "OTHER";
}

async function processSubscriptionLifecycleEvent(event: AsaasEvent, hook: { id: number; claimToken: string }) {
  const payload = event.subscription;
  const subscriptionId = nonEmptyString(payload?.id);
  if (!subscriptionId) throw new Error("invalid_event");
  const eventExternalReference = nonEmptyString(payload?.externalReference);
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const identity = await client.query<{ id: number; guildId: string }>(
      `SELECT id, "guildId" FROM "BillingSubscription"
       WHERE provider = 'ASAAS' AND ("externalSubscriptionId" = $1 OR ($2::text IS NOT NULL AND ("externalSubscriptionId" = 'checkout:' || $2 OR metadata->>'checkoutOrderId' = $2)))
       ORDER BY CASE WHEN "externalSubscriptionId" = $1 THEN 0 ELSE 1 END LIMIT 1`, [subscriptionId, eventExternalReference],
    );
    if (!identity.rowCount) {
      const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $2`, [hook.id, hook.claimToken]);
      if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
      await client.query("COMMIT");
      return;
    }
    await lockGuildBilling(client, identity.rows[0].guildId);
    const selected = await client.query<{ id: number; guildId: string; externalSubscriptionId: string | null; status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; metadata: Record<string, unknown> | null }>(
      `SELECT id, "guildId", "externalSubscriptionId", status::text, "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd", "cancelAtPeriodEnd", metadata
       FROM "BillingSubscription" WHERE id = $1 FOR UPDATE`, [identity.rows[0].id],
    );
    const local = selected.rows[0];
    // Lock the local subscription before taking the provider snapshot. If a
    // cancellation intent was recorded while this webhook waited, the state
    // below observes it and cannot erase an in-flight DELETE.
    const providerResult = await getAsaasSubscriptionState(subscriptionId);
    const provider: AsaasSubscription = providerResult.subscription ?? payload ?? { id: subscriptionId };
    if (nonEmptyString(provider.id) !== subscriptionId) throw new Error("payment_identity_mismatch");
    const externalReference = nonEmptyString(provider.externalReference) ?? eventExternalReference;
    if (!local || local.guildId !== identity.rows[0].guildId || local.metadata?.recurring !== true || local.metadata?.environment !== config().environment ||
      (externalReference !== null && externalReference !== local.metadata?.checkoutOrderId)) {
      const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET status = 'FAILED', "lastError" = 'subscription_identity_mismatch' WHERE id = $1 AND "lastError" = $2`, [hook.id, hook.claimToken]);
      if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
      await client.query("COMMIT");
      return;
    }
    const expectedCycle = Number(local.metadata.durationMonths) === 1 ? "MONTHLY" : Number(local.metadata.durationMonths) === 6 ? "SEMIANNUALLY" : Number(local.metadata.durationMonths) === 12 ? "YEARLY" : null;
    const cycle = nonEmptyString(provider.cycle);
    const value = amountInCents(provider.value);
    const paymentType = nonEmptyString(provider.billingType);
    const awaitingFirstPayment = local.metadata.state === "AWAITING_FIRST_PAYMENT";
    if (!expectedCycle || (cycle && cycle !== expectedCycle) || (value !== null && value !== Number(local.metadata.amountCents)) || (paymentType && paymentType !== "CREDIT_CARD")) {
      await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata) VALUES ('SYSTEM',$1,'ASAAS_SUBSCRIPTION_REQUIRES_REVIEW','SUBSCRIPTION_MISMATCH',$2::jsonb,$3::jsonb)`, [local.guildId, JSON.stringify({ subscriptionId: local.id }), JSON.stringify({ providerSubscriptionId: subscriptionId, eventType: event.event })]);
      const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $2`, [hook.id, hook.claimToken]);
      if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
      await client.query("COMMIT");
      return;
    }
    // Event names can be stale or arrive out of order. Only the authoritative
    // current API state determines whether renewal is actually disabled.
    const remoteActive = providerResult.status === "ACTIVE";
    const externalInactive = ["INACTIVE", "DELETED", "EXPIRED"].includes(providerResult.status);
    const periodEnd = local.currentPeriodEnd;
    const paidPeriodCurrent = ["ACTIVE", "TRIALING"].includes(local.status)
      && periodEnd !== null && paidAccessEnd(periodEnd).getTime() > Date.now();
    const priorCancellation = local.metadata.cancellation as Record<string, unknown> | undefined;
    const cancellationInFlight = ["REQUESTED", "UNCERTAIN"].includes(nonEmptyString(priorCancellation?.status) ?? "");
    const clearConfirmedCancellation = remoteActive && !cancellationInFlight;
    const cancellation = externalInactive && priorCancellation?.status !== "CONFIRMED"
      ? { status: "CONFIRMED", confirmedAt: new Date().toISOString(), providerStatus: providerResult.status, source: "WEBHOOK" }
      : undefined;
    const nextStatus = awaitingFirstPayment ? "PAST_DUE"
      : externalInactive ? paidPeriodCurrent ? "ACTIVE" : "EXPIRED"
        : remoteActive && paidPeriodCurrent ? "ACTIVE" : local.status;
    const nextMetadata: Record<string, unknown> = { ...local.metadata, providerStatus: providerResult.status, nextDueDate: nonEmptyString(provider.nextDueDate), state: awaitingFirstPayment ? "AWAITING_FIRST_PAYMENT" : remoteActive && local.metadata.state === "CANCELED" ? "ACTIVE" : local.metadata.state };
    if (clearConfirmedCancellation) delete nextMetadata.cancellation;
    else if (cancellation) nextMetadata.cancellation = cancellation;
    if (local.externalSubscriptionId !== subscriptionId) {
      const collision = await client.query(`SELECT id FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1 AND id <> $2`, [subscriptionId, local.id]);
      if (collision.rowCount) throw new Error("payment_order_changed");
    }
    await client.query(
      `UPDATE "BillingSubscription" SET "externalSubscriptionId" = $2, status = $3::"BillingSubscriptionStatus", "cancelAtPeriodEnd" = CASE WHEN $4 THEN true WHEN $5 THEN false ELSE "cancelAtPeriodEnd" END, metadata = $6::jsonb, "updatedAt" = NOW() WHERE id = $1`,
      [local.id, subscriptionId, nextStatus, externalInactive, clearConfirmedCancellation, JSON.stringify(nextMetadata)],
    );
    const order = await client.query<{ id: string; status: string }>(`SELECT id, status FROM "BillingPaymentOrder" WHERE "subscriptionId" = $1 ORDER BY "paidAt" DESC NULLS LAST, "createdAt" DESC LIMIT 1`, [local.id]);
    const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4, status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $5`, [hook.id, order.rows[0]?.id ?? null, event.event, trustedProviderInstant(event.dateCreated), hook.claimToken]);
    if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
    if (order.rowCount) await insertTimelineEntry(client, { orderId: order.rows[0].id, type: "WEBHOOK", eventType: event.event, webhookId: hook.id, occurredAt: trustedProviderInstant(event.dateCreated), fromStatus: order.rows[0].status, toStatus: order.rows[0].status, reason: externalInactive ? "SUBSCRIPTION_RENEWAL_STOPPED" : "SUBSCRIPTION_STATE_SYNCED" });
    if (cancellation) await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata) VALUES ('SYSTEM',$1,'ASAAS_SUBSCRIPTION_CANCELED','PROVIDER_SUBSCRIPTION_INACTIVE',$2::jsonb,$3::jsonb)`, [local.guildId, JSON.stringify({ subscriptionId: local.id, cancelAtPeriodEnd: true, currentPeriodEnd: periodEnd?.toISOString() ?? null }), JSON.stringify({ providerSubscriptionId: subscriptionId, providerStatus: providerResult.status })]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

async function processOverdueSubscriptionPayment(payment: AsaasPayment, hook: { id: number; claimToken: string }, event: AsaasEvent) {
  const subscriptionId = nonEmptyString(payment.subscription);
  if (!subscriptionId) return false;
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const identity = await client.query<{ id: number; guildId: string }>(`SELECT id, "guildId" FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1`, [subscriptionId]);
    if (!identity.rowCount) {
      const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $2`, [hook.id, hook.claimToken]);
      if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
      await client.query("COMMIT");
      return true;
    }
    await lockGuildBilling(client, identity.rows[0].guildId);
    const local = await client.query<{ id: number; end: Date | null; metadata: Record<string, unknown> | null }>(`SELECT id, "currentPeriodEnd" AT TIME ZONE 'UTC' AS end, metadata FROM "BillingSubscription" WHERE id = $1 FOR UPDATE`, [identity.rows[0].id]);
    if (local.rows[0]?.metadata?.environment !== config().environment || local.rows[0]?.metadata?.recurring !== true) throw new Error("payment_order_changed");
    const ended = !local.rows[0].end || local.rows[0].end.getTime() <= Date.now();
    const metadata = { ...local.rows[0].metadata, lastPaymentFailure: { status: nonEmptyString(payment.status), eventType: event.event, occurredAt: trustedProviderInstant(event.dateCreated)?.toISOString() ?? new Date().toISOString() } };
    await client.query(`UPDATE "BillingSubscription" SET status = CASE WHEN $2 THEN 'PAST_DUE'::"BillingSubscriptionStatus" ELSE status END, metadata = $3::jsonb, "updatedAt" = NOW() WHERE id = $1`, [local.rows[0].id, ended, JSON.stringify(metadata)]);
    const order = await client.query<{ id: string }>(`SELECT id FROM "BillingPaymentOrder" WHERE "subscriptionId" = $1 ORDER BY "paidAt" DESC NULLS LAST, "createdAt" DESC LIMIT 1`, [local.rows[0].id]);
    const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4, status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $5`, [hook.id, order.rows[0]?.id ?? null, event.event, trustedProviderInstant(event.dateCreated), hook.claimToken]);
    if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
    if (order.rowCount) await insertTimelineEntry(client, { orderId: order.rows[0].id, type: "WEBHOOK", eventType: event.event, webhookId: hook.id, occurredAt: trustedProviderInstant(event.dateCreated), fromStatus: "PAID", toStatus: "PAID", reason: "SUBSCRIPTION_PAYMENT_OVERDUE" });
    await client.query("COMMIT");
    return true;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

export async function processAsaasEvent(event: AsaasEvent) {
  if (!event || typeof event.event !== "string" || !event.event.trim()) throw new Error("invalid_event");
  const stubPaymentId = nonEmptyString(event.payment?.id);
  const eventId = webhookEventId(event, stubPaymentId);
  const hook = await persistWebhook(event, eventId);
  if (hook.processed) {
    if (hook.exactEnvelope) await auditProcessedWebhookReplay(hook.id);
    return;
  }
  if (event.event.startsWith("SUBSCRIPTION_")) {
    try {
      await processSubscriptionLifecycleEvent(event, hook);
      return;
    } catch (error) {
      const failureCode = safeFailureCode(error);
      try { await markWebhookFailed(hook.id, failureCode, hook.claimToken); } catch { /* preserve original processing failure */ }
      throw new Error(failureCode);
    }
  }
  if (["CHECKOUT_CREATED", "CHECKOUT_PAID", "CHECKOUT_CANCELED", "CHECKOUT_EXPIRED"].includes(event.event)) {
    try {
      const checkoutId = nonEmptyString(event.checkout?.id);
      if (!checkoutId) throw new Error("invalid_event");
      let candidate = await databasePool.query<{ id: string; guildId: string; status: string; paymentMethod: "PIX" | "CREDIT_CARD"; providerCheckoutId: string | null; providerPaymentId: string | null; paidAt: Date | null; subscriptionId: number | null }>(
        `SELECT id, "guildId", status, "paymentMethod", "providerCheckoutId", "providerPaymentId", "paidAt", "subscriptionId" FROM "BillingPaymentOrder" WHERE "providerCheckoutId" = $1`, [checkoutId],
      );
      const externalReference = nonEmptyString(event.checkout?.externalReference);
      if (!candidate.rowCount && externalReference) {
        candidate = await databasePool.query(`SELECT id, "guildId", status, "paymentMethod", "providerCheckoutId", "providerPaymentId", "paidAt", "subscriptionId" FROM "BillingPaymentOrder" WHERE id = $1`, [externalReference]);
      }
      if (!candidate.rowCount || candidate.rows[0].paymentMethod !== "CREDIT_CARD") throw new Error("unmatched_payment");
      const orderIdentity = candidate.rows[0];
      if (event.event === "CHECKOUT_PAID" && externalReference !== null && externalReference !== orderIdentity.id) throw new Error("payment_order_changed");
      if (event.event === "CHECKOUT_PAID" && orderIdentity.providerCheckoutId !== checkoutId) throw new Error("payment_order_changed");
      const eventAt = trustedProviderInstant(event.dateCreated);

      if (event.event === "CHECKOUT_CREATED") {
        const client = await databasePool.connect();
        try {
          await client.query("BEGIN");
          await lockGuildBilling(client, orderIdentity.guildId);
          const selected = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [orderIdentity.id]);
          const order = selected.rows[0];
          if (!order || order.paymentMethod !== "CREDIT_CARD" || (order.providerCheckoutId && order.providerCheckoutId !== checkoutId)) throw new Error("payment_order_changed");
          if (["CREATING", "UNCERTAIN"].includes(order.status) && !order.providerCheckoutId) {
            const minutes = Number((event.checkout as Record<string, unknown>).minutesToExpire);
            const expiry = eventAt && Number.isInteger(minutes) && minutes >= 10 && minutes <= 1440
              ? new Date(eventAt.getTime() + minutes * 60_000)
              : new Date(Date.now() + CARD_CHECKOUT_VALIDITY_MINUTES * 60_000);
            await client.query(`UPDATE "BillingPaymentOrder" SET status = 'PENDING', "providerCheckoutId" = $2, "providerExpiresAt" = $3::timestamptz, "expiresAt" = $3::timestamptz + INTERVAL '5 minutes', "updatedAt" = NOW() WHERE id = $1`, [order.id, checkoutId, expiry]);
          }
          const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4, status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $5`, [hook.id, order.id, event.event, eventAt, hook.claimToken]);
          if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
          await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId: hook.id, occurredAt: eventAt, fromStatus: order.status, toStatus: ["CREATING", "UNCERTAIN"].includes(order.status) && !order.providerCheckoutId ? "PENDING" : order.status, reason: "CHECKOUT_CREATED" });
          await client.query("COMMIT");
        } catch (error) { await client.query("ROLLBACK"); throw error; }
        finally { client.release(); }
        return;
      }

      if (event.event === "CHECKOUT_CANCELED" || event.event === "CHECKOUT_EXPIRED") {
        const client = await databasePool.connect();
        try {
          await client.query("BEGIN");
          await lockGuildBilling(client, orderIdentity.guildId);
          const selected = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [orderIdentity.id]);
          const order = selected.rows[0];
          if (!order || order.paymentMethod !== "CREDIT_CARD" || (order.providerCheckoutId !== null && order.providerCheckoutId !== checkoutId)) throw new Error("payment_order_changed");
          const paidCheckoutEvidence = await client.query(
            `SELECT 1 FROM "BillingWebhookEvent"
             WHERE "paymentOrderId" = $1 AND "providerEventType" = 'CHECKOUT_PAID' AND status = 'PROCESSED'
             LIMIT 1`, [order.id],
          );
          const nextStatus = "EXPIRED";
          if (!paidCheckoutEvidence.rowCount && ["CREATING", "PENDING", "UNCERTAIN"].includes(order.status)) {
            const transitioned = await client.query(
              `UPDATE "BillingPaymentOrder" SET status = $2, "providerCheckoutId" = COALESCE("providerCheckoutId", $3), "updatedAt" = NOW() WHERE id = $1 AND status = $4 RETURNING id`,
              [order.id, nextStatus, checkoutId, order.status],
            );
            if (transitioned.rowCount) {
              await client.query(
                `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState")
                 VALUES ('SYSTEM',$1,'ASAAS_ORDER_STATUS',$2,$3::jsonb)`,
                [order.guildId, event.event, JSON.stringify({ orderId: order.id, status: nextStatus, paymentMethod: "CREDIT_CARD" })],
              );
            }
          }
          const updatedHook = await client.query(`UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4, status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $5`, [hook.id, order.id, event.event, eventAt, hook.claimToken]);
          if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
          await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId: hook.id, occurredAt: eventAt, fromStatus: order.status, toStatus: !paidCheckoutEvidence.rowCount && ["CREATING", "PENDING", "UNCERTAIN"].includes(order.status) ? nextStatus : order.status, reason: paidCheckoutEvidence.rowCount ? "LATE_CHECKOUT_TERMINAL_EVENT_IGNORED_AFTER_PAID_EVIDENCE" : event.event });
          await client.query("COMMIT");
        } catch (error) { await client.query("ROLLBACK"); throw error; }
        finally { client.release(); }
        return;
      }

      // PAYMENT_CONFIRMED can settle and activate this exact local order before
      // the complementary CHECKOUT_PAID webhook arrives. In that case, the
      // Checkout payment list may omit the recurring initial charge. Accept
      // only a matching, already-paid local order and record the Checkout event
      // without changing its financial or entitlement state.
      if (event.event === "CHECKOUT_PAID" && orderIdentity.status === "PAID" &&
        orderIdentity.providerCheckoutId === checkoutId && orderIdentity.providerPaymentId && orderIdentity.paidAt &&
        (externalReference === null || externalReference === orderIdentity.id)) {
        const client = await databasePool.connect();
        try {
          await client.query("BEGIN");
          await lockGuildBilling(client, orderIdentity.guildId);
          const selected = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [orderIdentity.id]);
          const order = selected.rows[0];
          if (order && order.paymentMethod === "CREDIT_CARD" && order.status === "PAID" &&
            order.providerCheckoutId === checkoutId && order.providerPaymentId && order.paidAt &&
            (externalReference === null || externalReference === order.id)) {
            const updatedHook = await client.query(
              `UPDATE "BillingWebhookEvent"
               SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4,
                   status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL
               WHERE id = $1 AND "lastError" = $5`,
              [hook.id, order.id, event.event, eventAt, hook.claimToken],
            );
            if (!updatedHook.rowCount) throw new Error("webhook_claim_lost");
            await insertTimelineEntry(client, {
              orderId: order.id,
              type: "WEBHOOK",
              eventType: event.event,
              webhookId: hook.id,
              occurredAt: eventAt,
              fromStatus: "PAID",
              toStatus: "PAID",
              reason: "CHECKOUT_PAID_AFTER_FINANCIAL_CONFIRMATION",
            });
            await client.query(
              `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", metadata)
               VALUES ('SYSTEM',$1,'ASAAS_CHECKOUT_PAID_CONFIRMED','FINANCIAL_PAYMENT_ALREADY_CONFIRMED',$2::jsonb,$3::jsonb)`,
              [order.guildId, JSON.stringify({ orderId: order.id, status: "PAID", checkoutIdMatched: true, paymentAlreadyAssociated: true }), JSON.stringify({ checkoutId, webhookEventId: hook.id })],
            );
            await client.query("COMMIT");
            return;
          }
          await client.query("ROLLBACK");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      }

      const payments = await asaas(`/payments?checkoutSession=${encodeURIComponent(checkoutId)}&limit=100`) as { data?: unknown; hasMore?: unknown };
      if (!Array.isArray(payments.data) || payments.hasMore !== false) throw new Error("provider_payment_invalid");
      const paidPayments = payments.data.filter((item): item is AsaasPayment => Boolean(item && typeof item === "object" && ["CONFIRMED", "RECEIVED"].includes(nonEmptyString((item as AsaasPayment).status) ?? "")));
      if (!paidPayments.length) {
        if (orderIdentity.subscriptionId !== null) {
          const recurring = await databasePool.query<{ recurring: string | null }>(
            `SELECT metadata->>'recurring' AS recurring FROM "BillingSubscription" WHERE id = $1`, [orderIdentity.subscriptionId],
          );
          if (recurring.rows[0]?.recurring === "true") {
            const client = await databasePool.connect();
            try {
              await client.query("BEGIN");
              await lockGuildBilling(client, orderIdentity.guildId);
              const selected = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [orderIdentity.id]);
              const order = selected.rows[0];
              if (!order || order.paymentMethod !== "CREDIT_CARD" || order.providerCheckoutId !== checkoutId || order.subscriptionId !== orderIdentity.subscriptionId) throw new Error("payment_order_changed");
              if (order.status === "PAID" && order.providerPaymentId && order.paidAt) {
                // A concurrent PAYMENT_CONFIRMED already settled this order. Keep
                // the checkout notification as an idempotent informational event.
                const updated = await client.query(
                  `UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4, status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $5`,
                  [hook.id, order.id, event.event, eventAt, hook.claimToken],
                );
                if (!updated.rowCount) throw new Error("webhook_claim_lost");
                await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId: hook.id, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "CHECKOUT_PAID_AFTER_FINANCIAL_CONFIRMATION" });
              } else {
                const updated = await client.query(
                  `UPDATE "BillingWebhookEvent" SET "paymentOrderId" = $2, "providerEventType" = $3, "providerEventAt" = $4, status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $5`,
                  [hook.id, order.id, event.event, eventAt, hook.claimToken],
                );
                if (!updated.rowCount) throw new Error("webhook_claim_lost");
                await insertTimelineEntry(client, { orderId: order.id, type: "WEBHOOK", eventType: event.event, webhookId: hook.id, occurredAt: eventAt, fromStatus: order.status, toStatus: order.status, reason: "AWAITING_PAYMENT_CONFIRMATION" });
              }
              await client.query("COMMIT");
            } catch (error) { await client.query("ROLLBACK"); throw error; }
            finally { client.release(); }
            return;
          }
        }
        throw new Error("payment_not_confirmed");
      }
      if (paidPayments.some((payment) => !nonEmptyString(payment.id))) throw new Error("provider_payment_invalid");
      const paymentEvent: AsaasEvent = { ...event, payment: paidPayments[0] };
      if (paidPayments.length > 1) {
        const client = await databasePool.connect();
        try {
          await client.query("BEGIN");
          await lockGuildBilling(client, orderIdentity.guildId);
          const selected = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 FOR UPDATE`, [orderIdentity.id]);
          const order = selected.rows[0];
          if (!order || order.providerCheckoutId !== checkoutId || order.paymentMethod !== "CREDIT_CARD") throw new Error("payment_order_changed");
          await recordReview(client, { order, webhookId: hook.id, eventType: event.event, payment: paidPayments[0], eventAt, reason: "DUPLICATE_PAYMENT", financialPaymentReceived: true, canAssociatePaymentId: false, claimToken: hook.claimToken });
          await client.query("COMMIT");
        } catch (error) { await client.query("ROLLBACK"); throw error; }
        finally { client.release(); }
        return;
      }
      const processingError = await processCorrelatedEvent(paymentEvent, hook.id, paidPayments[0], eventAt, { id: orderIdentity.id, guildId: orderIdentity.guildId }, hook.claimToken, null);
      if (processingError) throw new Error(processingError);
      return;
    } catch (error) {
      const failureCode = safeFailureCode(error);
      try { await markWebhookFailed(hook.id, failureCode, hook.claimToken); } catch { /* preserve original processing failure */ }
      throw new Error(failureCode);
    }
  }
  if (!isActionableEvent(event.event)) {
    const updated = await databasePool.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW(), "lastError" = NULL WHERE id = $1 AND "lastError" = $2`, [hook.id, hook.claimToken]);
    if (!updated.rowCount) throw new Error("webhook_claim_lost");
    return;
  }
  if (!stubPaymentId) {
    await markWebhookFailed(hook.id, "missing_payment_id", hook.claimToken);
    throw new Error("missing_payment_id");
  }

  try {
    const payment = await asaas(`/payments/${encodeURIComponent(stubPaymentId)}`) as AsaasPayment;
    if (nonEmptyString(payment.id) !== stubPaymentId) throw new Error("payment_identity_mismatch");
    if (event.event === "PAYMENT_OVERDUE" && await processOverdueSubscriptionPayment(payment, hook, event)) return;
    const hasSubscriptionAnchor = nonEmptyString(payment.subscription) !== null;
    // Renewal payments must attach to their own subscription first. Their
    // checkoutSession/externalReference can still point at the initial order.
    let candidate: { id: string; guildId: string; matchedByQr: boolean } | null = null;
    if (hasSubscriptionAnchor && isRefundOrDisputeEvent(event.event)) {
      candidate = await locateKnownRecurringPaymentOrder(payment);
    } else if (hasSubscriptionAnchor && ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"].includes(event.event) &&
      ["CONFIRMED", "RECEIVED"].includes(nonEmptyString(payment.status) ?? "")) {
      candidate = await createRecurringRenewalOrder(payment);
    }
    if (!candidate && !hasSubscriptionAnchor) candidate = await locatePaymentOrder(payment, event.payment);
    if (!candidate && hasSubscriptionAnchor && ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"].includes(event.event)) {
      const initialOrder = await locatePaymentOrder(payment, event.payment);
      if (initialOrder) {
        const placeholder = await databasePool.query<{ state: string | null; checkoutOrderId: string | null }>(
          `SELECT s.metadata->>'state' AS state, s.metadata->>'checkoutOrderId' AS "checkoutOrderId"
           FROM "BillingPaymentOrder" p JOIN "BillingSubscription" s ON s.id = p."subscriptionId" WHERE p.id = $1`, [initialOrder.id],
        );
        if (placeholder.rows[0]?.state === "AWAITING_FIRST_PAYMENT" && placeholder.rows[0]?.checkoutOrderId === initialOrder.id) candidate = initialOrder;
      }
    }
    if (!candidate) {
      await markUnmatchedWebhook(hook.id, payment, event.event, hook.claimToken);
      return;
    }
    if (candidate && payment.billingType === "CREDIT_CARD") {
      const order = await databasePool.query<{ status: string; paymentMethod: string; providerCheckoutId: string | null; subscriptionId: number | null }>(`SELECT status, "paymentMethod", "providerCheckoutId", "subscriptionId" FROM "BillingPaymentOrder" WHERE id = $1`, [candidate.id]);
      if (order.rows[0]?.paymentMethod === "CREDIT_CARD" && ((!order.rows[0].providerCheckoutId && order.rows[0].subscriptionId === null) || order.rows[0].status === "CREATING")) {
        await markWebhookFailed(hook.id, "payment_order_changed", hook.claimToken);
        throw new Error("payment_order_changed");
      }
    }
    const processingError = await processCorrelatedEvent(event, hook.id, payment, trustedProviderInstant(event.dateCreated), candidate, hook.claimToken, hook.flexibleRetry);
    if (processingError) throw new Error(processingError);
  } catch (error) {
    const failureCode = safeFailureCode(error);
    try { await markWebhookFailed(hook.id, failureCode, hook.claimToken); } catch { /* preserve original processing failure */ }
    throw new Error(failureCode);
  }
}
