import "server-only";
import { randomUUID } from "crypto";
import QRCode from "qrcode";
import { databasePool } from "@/lib/database";
import { hasActivePremium, lockGuildBilling } from "@/lib/billing";

const PRICES: Record<number, number> = { 1: 1500, 6: 7500, 12: 13500 };
const PIX_VALIDITY_SECONDS = 5 * 60;
// Give the provider time to register a payment made near expiry before querying it.
// This is a grace period, not a guarantee about provider or webhook latency.
const PIX_RECONCILIATION_GRACE_MS = 5 * 60 * 1000;
type Order = { id: string; guildId: string; discordUserId: string; durationMonths: number; amountCents: number; status: string; providerQrCodeId: string | null; qrPayload: string | null; qrImage: string | null; expiresAt: Date; paidAt: Date | null; environment: string };

function config() {
  const environment = process.env.ASAAS_ENVIRONMENT;
  const apiKey = process.env.ASAAS_API_KEY;
  if ((environment !== "sandbox" && environment !== "production") || !apiKey) throw new Error("Asaas configuration unavailable");
  return { environment, apiKey, url: environment === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3" };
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

async function asaas(path: string, init: RequestInit = {}) {
  const { url, apiKey } = config();
  const response = await fetch(`${url}${path}`, { ...init, cache: "no-store", signal: AbortSignal.timeout(15000), headers: { "access_token": apiKey, "Content-Type": "application/json", "User-Agent": "AlbionEventBot/1.0", ...init.headers } });
  if (!response.ok) throw new Error(`Asaas request failed (${response.status})`);
  return response.json();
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
    if (await hasActivePremium(client, guildId)) throw new Error("active_premium");
    // Only known, expired QR codes may leave the open set. Unknown outcomes
    // require operator reconciliation and never expire automatically.
    const existing = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') FOR UPDATE`, [guildId]);
    if (existing.rowCount) {
      order = existing.rows[0];
      if (order.status === "PENDING" && order.providerQrCodeId && order.expiresAt.getTime() + PIX_RECONCILIATION_GRACE_MS < Date.now()) {
        // Before allowing another charge, reconcile the expired QR with the
        // provider. Any receipt waits for the webhook, even if it arrived late.
        const payments = await asaas(`/payments?pixQrCodeId=${encodeURIComponent(order.providerQrCodeId)}&limit=1`);
        if (!Array.isArray(payments.data) || payments.data.length > 0) throw new Error("order_in_progress");
        await client.query(`UPDATE "BillingPaymentOrder" SET status = 'EXPIRED', "updatedAt" = NOW() WHERE id = $1`, [order.id]);
        await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_ORDER_STATUS','EXPIRED',$2::jsonb)`, [guildId, JSON.stringify({ orderId: order.id, status: 'EXPIRED' })]);
      } else {
        if (order.discordUserId !== discordUserId || order.durationMonths !== months || order.status !== "PENDING" || order.expiresAt <= new Date()) throw new Error("order_in_progress");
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
    const updated = await databasePool.query<Order>(`WITH changed AS (UPDATE "BillingPaymentOrder" SET status = 'PENDING', "providerQrCodeId" = $2, "qrPayload" = $3, "qrImage" = $4, "expiresAt" = $5, "updatedAt" = NOW() WHERE id = $1 AND status = 'CREATING' RETURNING *) , audit AS (INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") SELECT 'SYSTEM', "guildId", 'ASAAS_ORDER_STATUS', 'PENDING', jsonb_build_object('orderId',id,'status','PENDING') FROM changed) SELECT * FROM changed`, [order.id, qr.id, pixPayload, image, new Date(requestStartedAt + PIX_VALIDITY_SECONDS * 1000)]);
    if (updated.rowCount) return updated.rows[0];
    const current = await databasePool.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1`, [order.id]);
    if (!current.rowCount) throw new Error("Order disappeared");
    return current.rows[0];
  } catch (error) {
    await databasePool.query(`WITH changed AS (UPDATE "BillingPaymentOrder" SET status = 'UNCERTAIN', "updatedAt" = NOW() WHERE id = $1 AND status = 'CREATING' RETURNING *) INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") SELECT 'SYSTEM', "guildId", 'ASAAS_ORDER_STATUS', 'UNCERTAIN', jsonb_build_object('orderId',id,'status','UNCERTAIN') FROM changed`, [order.id]);
    throw error;
  }
}

export async function getPixOrder(guildId: string, orderId: string) {
  const result = await databasePool.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE id = $1 AND "guildId" = $2`, [orderId, guildId]);
  return result.rows[0] ?? null;
}

export async function getActivePixOrder(guildId: string) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asaas-order:${guildId}`]);
    const result = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') FOR UPDATE`, [guildId]);
    const order = result.rows[0];
    if (order?.status === "PENDING" && order.providerQrCodeId && order.expiresAt.getTime() + PIX_RECONCILIATION_GRACE_MS < Date.now()) {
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
  return { id: order.id, status: order.status, months: order.durationMonths, amountCents: order.amountCents, expiresAt: order.expiresAt, qrPayload: order.qrPayload, qrImage: order.qrImage };
}

type Event = { id?: string; event: string; payment?: { id?: string; pixQrCodeId?: string; status?: string } };

export async function processAsaasEvent(event: Event) {
  if (!event.event || (!event.id && !event.payment?.id)) throw new Error("Invalid event");
  const eventId = event.id || `payment:${event.event}:${event.payment?.id}:${event.payment?.status ?? "unknown"}`;
  // Do not persist sensitive payer data or tokens from unsolicited events.
  const safeEvent = { id: event.id, event: event.event, paymentId: event.payment?.id, pixQrCodeId: event.payment?.pixQrCodeId };
  await databasePool.query(`INSERT INTO "BillingWebhookEvent" (provider, "externalEventId", payload) VALUES ('ASAAS',$1,$2::jsonb) ON CONFLICT (provider, "externalEventId") DO NOTHING`, [eventId, JSON.stringify(safeEvent)]);
  const actionable = ["PAYMENT_RECEIVED", "PAYMENT_REFUNDED", "PAYMENT_PARTIALLY_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED", "PAYMENT_CHARGEBACK_DISPUTE"];
  if (!actionable.includes(event.event)) {
    await databasePool.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW() WHERE provider = 'ASAAS' AND "externalEventId" = $1`, [eventId]);
    return;
  }
  if (!event.payment?.id) throw new Error("Missing payment id");
  const payment = await asaas(`/payments/${encodeURIComponent(event.payment.id)}`);
  if (payment.id !== event.payment.id || (event.payment.pixQrCodeId && payment.pixQrCodeId !== event.payment.pixQrCodeId) || payment.billingType !== "PIX" || payment.deleted === true) throw new Error("Payment not verified");
  if (event.event === "PAYMENT_RECEIVED" && payment.status !== "RECEIVED") throw new Error("Payment not yet received");
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const hook = await client.query<{ status: string }>(`SELECT status FROM "BillingWebhookEvent" WHERE provider = 'ASAAS' AND "externalEventId" = $1 FOR UPDATE`, [eventId]);
    if (hook.rows[0].status === "PROCESSED") { await client.query("COMMIT"); return; }
    const match = await client.query<{ guildId: string }>(`SELECT "guildId" FROM "BillingPaymentOrder" WHERE ("providerQrCodeId" IS NOT NULL AND "providerQrCodeId" = $1) OR (id = $2 AND status IN ('CREATING','UNCERTAIN'))`, [payment.pixQrCodeId ?? null, payment.externalReference ?? null]);
    if (match.rowCount) await lockGuildBilling(client, match.rows[0].guildId);
    const result = await client.query<Order>(`SELECT * FROM "BillingPaymentOrder" WHERE ("providerQrCodeId" IS NOT NULL AND "providerQrCodeId" = $1) OR (id = $2 AND status IN ('CREATING','UNCERTAIN')) FOR UPDATE`, [payment.pixQrCodeId ?? null, payment.externalReference ?? null]);
    if (result.rowCount && (!match.rowCount || match.rows[0].guildId !== result.rows[0].guildId)) throw new Error("Payment order changed while processing");
    if (!result.rowCount) {
      if (typeof payment.externalReference === "string") {
        const pending = await client.query(`SELECT 1 FROM "BillingPaymentOrder" WHERE id = $1 AND status IN ('CREATING','UNCERTAIN')`, [payment.externalReference]);
        if (pending.rowCount) throw new Error("Identified QR creation pending");
      }
      // Persist unmatched receipts for reconciliation without blocking the
      // provider queue for payments unrelated to this application.
      await client.query(`UPDATE "BillingWebhookEvent" SET status = 'FAILED', "lastError" = 'Unmatched payment: manual review required' WHERE provider = 'ASAAS' AND "externalEventId" = $1`, [eventId]);
      await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", action, reason, "afterState") VALUES ('SYSTEM','ASAAS_UNMATCHED_PAYMENT','Manual reconciliation required',$1::jsonb)`, [JSON.stringify({ eventId, paymentId: payment.id, pixQrCodeId: payment.pixQrCodeId ?? null })]);
      await client.query("COMMIT");
      return;
    }
    const order = result.rows[0];
    if (order.environment !== config().environment || Math.round(Number(payment.value) * 100) !== order.amountCents || (payment.externalReference && payment.externalReference !== order.id) || (!order.providerQrCodeId && payment.externalReference !== order.id)) throw new Error("Payment mismatch");
    if (event.event === "PAYMENT_RECEIVED" && payment.status === "RECEIVED" && !order.paidAt) {
      if (await hasActivePremium(client, order.guildId)) {
        await client.query(`UPDATE "BillingPaymentOrder" SET status = 'REVIEW', "providerPaymentId" = $2, "paidAt" = NOW(), "updatedAt" = NOW() WHERE id = $1`, [order.id, payment.id]);
        await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_PAYMENT_REQUIRES_REVIEW','ACTIVE_PREMIUM',$2::jsonb)`, [order.guildId, JSON.stringify({ orderId: order.id, paymentId: payment.id })]);
        await client.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW() WHERE provider = 'ASAAS' AND "externalEventId" = $1`, [eventId]);
        await client.query("COMMIT");
        return;
      }
      const currentPeriodStart = new Date();
      const currentPeriodEnd = addUtcMonths(currentPeriodStart, order.durationMonths);
      const durationDays = Math.round((currentPeriodEnd.getTime() - currentPeriodStart.getTime()) / 86_400_000);
      await client.query(`INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", metadata, "updatedAt") VALUES ($1,'BUNDLE','ASAAS','ACTIVE',$2,$3,$4,$5,$6::jsonb,$7)`, [order.guildId, `payment:${order.id}`, utcTimestamp(currentPeriodStart), utcTimestamp(currentPeriodEnd), order.discordUserId, JSON.stringify({ orderId: order.id, paymentId: payment.id, durationMonths: order.durationMonths, durationDays }), utcTimestamp(currentPeriodStart)]);
      await client.query(`UPDATE "BillingPaymentOrder" SET status = 'PAID', "providerPaymentId" = $2, "providerQrCodeId" = COALESCE("providerQrCodeId",$3), "paidAt" = NOW(), "updatedAt" = NOW() WHERE id = $1`, [order.id, payment.id, payment.pixQrCodeId ?? null]);
      await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState") VALUES ('SYSTEM',$1,'ASAAS_ORDER_STATUS','PAID',$2::jsonb)`, [order.guildId, JSON.stringify({ orderId: order.id, paymentId: payment.id, status: 'PAID' })]);
    } else if (event.event === "PAYMENT_REFUNDED" || event.event === "PAYMENT_PARTIALLY_REFUNDED" || event.event.startsWith("PAYMENT_CHARGEBACK_")) {
      // Preserve access until an explicit refund policy is defined; the order
      // and immutable webhook record make the case available for review.
      await client.query(`UPDATE "BillingPaymentOrder" SET status = $2, "updatedAt" = NOW() WHERE id = $1`, [order.id, event.event === "PAYMENT_REFUNDED" ? "REFUNDED" : event.event === "PAYMENT_PARTIALLY_REFUNDED" ? "PARTIALLY_REFUNDED" : "DISPUTED"]);
      await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "afterState", "createdAt") VALUES ('SYSTEM',$1,'ASAAS_PAYMENT_REQUIRES_REVIEW',$2,$3::jsonb,NOW())`, [order.guildId, event.event, JSON.stringify({ orderId: order.id, paymentId: payment.id })]);
    }
    await client.query(`UPDATE "BillingWebhookEvent" SET status = 'PROCESSED', "processedAt" = NOW() WHERE provider = 'ASAAS' AND "externalEventId" = $1`, [eventId]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
