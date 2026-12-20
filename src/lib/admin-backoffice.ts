import "server-only";

import { databasePool } from "@/lib/database";
import { paidAccessEndSql } from "@/lib/paid-access-expiry";
import { getDashboardBillingState, hasActivePremium, lockGuildBilling, type BillingPlan } from "@/lib/billing";
import { randomUUID } from "crypto";

export const ADMIN_PRODUCTS = ["EVENTS_MARKET", "KILLBOARD", "BUNDLE"] as const;
export type AdminProduct = (typeof ADMIN_PRODUCTS)[number];
export const ADMIN_MANUAL_ACTIONS = ["grant", "change", "extend", "revoke", "revoke_trial", "end_premium"] as const;
export type AdminManualAction = (typeof ADMIN_MANUAL_ACTIONS)[number];

const FEATURES: Record<AdminProduct, string[]> = {
  EVENTS_MARKET: ["EVENTS", "MARKET"],
  KILLBOARD: ["KILLBOARD"],
  BUNDLE: ["EVENTS", "MARKET", "KILLBOARD"],
};

export type AdminGuildFilters = {
  query?: string;
  status?: "configured" | "installed" | "absent" | "all";
  plan?: BillingPlan | "all";
  page?: number;
  pageSize?: number;
};

export type AdminGuildListItem = {
  guildId: string;
  guildName: string | null;
  language: string | null;
  configured: boolean;
  installed: boolean;
  plan: AdminProduct | null;
  subscriptionStatus: string | null;
  validUntil: Date | null;
};

function currentApplicationId() {
  return process.env.DISCORD_CLIENT_ID ?? "";
}

function pageValue(value: number | undefined, fallback: number, max: number) {
  return Math.min(Math.max(Math.floor(value ?? fallback), 1), max);
}

export async function getAdminOverview() {
  const applicationId = currentApplicationId();
  const result = await databasePool.query<{
    installed: string;
    configured: string;
    activeSubscriptions: string;
    activeTrials: string;
    expiringSoon: string;
    webhookFailures: string;
  }>(
    `SELECT
      (SELECT count(*) FROM "BotGuildInstallation" WHERE "applicationId" = $1) AS installed,
      (SELECT count(*) FROM "Guilds") AS configured,
      (SELECT count(DISTINCT "guildId") FROM "BillingSubscription" WHERE "status" = 'ACTIVE' AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (now() AT TIME ZONE 'UTC'))) AS "activeSubscriptions",
      (SELECT count(DISTINCT "guildId") FROM "BillingSubscription" WHERE "status" = 'TRIALING' AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (now() AT TIME ZONE 'UTC'))) AS "activeTrials",
      (SELECT count(DISTINCT "guildId") FROM "BillingSubscription" WHERE "status" IN ('ACTIVE','TRIALING') AND "currentPeriodEnd" > (now() AT TIME ZONE 'UTC') AND "currentPeriodEnd" <= (now() AT TIME ZONE 'UTC') + interval '7 days') AS "expiringSoon",
      (SELECT count(*) FROM "BillingWebhookEvent" WHERE "status" = 'FAILED') AS "webhookFailures"`,
    [applicationId],
  );

  const plans = await databasePool.query<{ product: AdminProduct; count: string }>(
    `SELECT "product", count(DISTINCT "guildId") AS count
     FROM "BillingSubscription"
     WHERE "status" IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (now() AT TIME ZONE 'UTC'))
     GROUP BY "product"`,
  );

  return {
    totals: Object.fromEntries(Object.entries(result.rows[0] ?? {}).map(([key, value]) => [key, Number(value)])),
    plans: Object.fromEntries(plans.rows.map((row) => [row.product, Number(row.count)])),
  };
}

export type AdminSaleFilter = "all" | "paid" | "pending" | "review" | "refunded" | "expired";

export type AdminSaleOrder = {
  id: string;
  guildId: string;
  guildName: string | null;
  amountCents: number;
  durationMonths: number;
  paymentMethod: string;
  status: string;
  reviewState: string | null;
  reviewReason: string | null;
  providerPaymentId: string | null;
  invoiceNumber: string | null;
  providerPaymentAdminUrl: string | null;
  subscriptionId: number | null;
  providerSubscriptionId: string | null;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean | null;
  providerQrCodeId: string | null;
  environment: string;
  createdAt: Date;
  expiresAt: Date;
  providerExpiresAt: Date | null;
  paidAt: Date | null;
  refundedCents: string;
  netCents: string;
  receivedAmountKnown: boolean;
  hasAmountMismatchEvidence: boolean;
};

const ADMIN_SALE_FILTERS: Record<AdminSaleFilter, string> = {
  all: "TRUE",
  paid: `p.status = 'PAID' AND p."reviewState" IS DISTINCT FROM 'OPEN'`,
  pending: `p.status IN ('CREATING','PENDING','UNCERTAIN') AND p."reviewState" IS DISTINCT FROM 'OPEN'`,
  review: `(p.status IN ('REVIEW','DISPUTED') OR p."reviewState" = 'OPEN')`,
  refunded: `p.status IN ('REFUNDED','PARTIALLY_REFUNDED')`,
  expired: `p.status = 'EXPIRED'`,
};

const ADMIN_SALE_RECEIVED_PREDICATE = `(p."paidAt" IS NOT NULL OR p.status IN ('PAID','REFUNDED','PARTIALLY_REFUNDED','DISPUTED'))`;
const ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE = `EXISTS (SELECT 1 FROM "BillingPaymentTimelineEntry" evidence WHERE evidence."paymentOrderId" = p.id AND evidence.reason = 'AMOUNT_MISMATCH')`;
const ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE = `(${ADMIN_SALE_RECEIVED_PREDICATE} AND NOT ${ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE})`;
function configuredAsaasEnvironment() {
  const environment = process.env.ASAAS_ENVIRONMENT;
  if (environment !== "sandbox" && environment !== "production") throw new Error("Asaas environment unavailable");
  return environment;
}

function asaasPaymentAdminUrl(environment: string, paymentMethod: string, invoiceNumber: unknown) {
  if (paymentMethod !== "CREDIT_CARD" || (environment !== "sandbox" && environment !== "production") ||
    typeof invoiceNumber !== "string" || !/^[0-9]{1,32}$/.test(invoiceNumber)) return null;
  const origin = environment === "sandbox" ? "https://sandbox.asaas.com" : "https://www.asaas.com";
  return `${origin}/payment/show/${invoiceNumber}`;
}

function withAsaasPaymentAdminUrl<T extends { environment: string; paymentMethod: string; invoiceNumber: unknown }>(order: T) {
  return { ...order, providerPaymentAdminUrl: asaasPaymentAdminUrl(order.environment, order.paymentMethod, order.invoiceNumber) };
}

export async function getAdminSales(filter: AdminSaleFilter = "all") {
  const environment = configuredAsaasEnvironment();
  const safeFilter = Object.hasOwn(ADMIN_SALE_FILTERS, filter) ? filter : "all";
  const listPredicate = ADMIN_SALE_FILTERS[safeFilter];
  const [summary, orders] = await Promise.all([
    databasePool.query<{ grossCents: string; refundedCents: string; netCents: string; paidCount: string; unaccountableCount: string; pendingCount: string; reviewCount: string; refundedCount: string; expiredCount: string }>(
      `WITH refunds AS (
         SELECT "paymentOrderId", SUM("amountCents") FILTER (WHERE status = 'DONE') AS "refundedCents"
         FROM "BillingPaymentRefund" GROUP BY "paymentOrderId"
       )
       SELECT COALESCE(SUM(p."amountCents") FILTER (WHERE ${ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE}), 0)::text AS "grossCents",
         COALESCE(SUM(COALESCE(r."refundedCents",0)) FILTER (WHERE ${ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE}), 0)::text AS "refundedCents",
         COALESCE(SUM(p."amountCents" - COALESCE(r."refundedCents",0)) FILTER (WHERE ${ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE}), 0)::text AS "netCents",
         COUNT(*) FILTER (WHERE ${ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE}) AS "paidCount",
         COUNT(*) FILTER (WHERE ${ADMIN_SALE_RECEIVED_PREDICATE} AND ${ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE}) AS "unaccountableCount",
         COUNT(*) FILTER (WHERE p.status IN ('CREATING','PENDING','UNCERTAIN')) AS "pendingCount",
         COUNT(*) FILTER (WHERE p.status IN ('REVIEW','DISPUTED') OR p."reviewState" = 'OPEN') AS "reviewCount",
         COUNT(*) FILTER (WHERE p.status IN ('REFUNDED','PARTIALLY_REFUNDED')) AS "refundedCount",
         COUNT(*) FILTER (WHERE p.status = 'EXPIRED') AS "expiredCount"
       FROM "BillingPaymentOrder" p LEFT JOIN refunds r ON r."paymentOrderId" = p.id
       WHERE p.provider = 'ASAAS' AND p.environment = $1`, [environment]),
    databasePool.query<AdminSaleOrder>(
      `WITH refunds AS (
         SELECT "paymentOrderId", SUM("amountCents") FILTER (WHERE status = 'DONE') AS "refundedCents"
         FROM "BillingPaymentRefund" GROUP BY "paymentOrderId"
       )
       SELECT p.id, p."guildId", g."guildName", p."amountCents", p."durationMonths", p."paymentMethod"::text AS "paymentMethod", p.status,
         p."reviewState"::text AS "reviewState", p."reviewReason"::text AS "reviewReason",
         p."providerPaymentId", p."invoiceNumber", p."providerQrCodeId", p.environment, p."createdAt", p."expiresAt",
         p."subscriptionId", s."externalSubscriptionId" AS "providerSubscriptionId", s.status::text AS "subscriptionStatus", s."cancelAtPeriodEnd",
         p."providerExpiresAt", p."paidAt", COALESCE(r."refundedCents",0)::text AS "refundedCents",
         CASE WHEN ${ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE} THEN (p."amountCents" - COALESCE(r."refundedCents",0))::text ELSE '0' END AS "netCents",
         (${ADMIN_SALE_RECEIVED_PREDICATE} AND NOT ${ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE}) AS "receivedAmountKnown",
         (${ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE}) AS "hasAmountMismatchEvidence"
       FROM "BillingPaymentOrder" p
       LEFT JOIN "Guilds" g ON g."guildID" = p."guildId"
       LEFT JOIN "BillingSubscription" s ON s.id = p."subscriptionId"
       LEFT JOIN refunds r ON r."paymentOrderId" = p.id
       WHERE p.provider = 'ASAAS' AND p.environment = $1 AND ${listPredicate}
       ORDER BY p."createdAt" DESC, p.id DESC LIMIT 100`, [environment]),
  ]);
  return { totals: summary.rows[0], orders: orders.rows.map(withAsaasPaymentAdminUrl), filter: safeFilter };
}

export async function getAdminSaleDetail(orderId: string) {
  const environment = configuredAsaasEnvironment();
  const order = await databasePool.query(
    `WITH refunds AS (
       SELECT "paymentOrderId", COALESCE(SUM("amountCents") FILTER (WHERE status = 'DONE'),0)::text AS "refundedCents"
       FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 GROUP BY "paymentOrderId"
     )
     SELECT p.id, p."guildId", g."guildName", p."durationMonths", p."amountCents",
       p.currency, p.provider, p."paymentMethod"::text AS "paymentMethod", p."providerCheckoutId", p.environment, p.status, p."providerQrCodeId", p."providerPaymentId", p."invoiceNumber",
       p."expiresAt", p."providerExpiresAt", p."providerConfirmedAt", p."paidAt", p."subscriptionId",
       s."externalSubscriptionId" AS "providerSubscriptionId", s.status::text AS "subscriptionStatus", s."cancelAtPeriodEnd", s."currentPeriodEnd" AT TIME ZONE 'UTC' AS "subscriptionPeriodEnd",
       (s.metadata->>'recurring' = 'true') AS "isRecurringSubscription", s.metadata->>'state' AS "subscriptionState",
       p."reviewState"::text AS "reviewState", p."reviewReason"::text AS "reviewReason", p."reviewNotes",
       p."reviewedAt", p."reviewedBy", p."createdAt", p."updatedAt",
       COALESCE(r."refundedCents",'0') AS "refundedCents",
       CASE WHEN ${ADMIN_SALE_ACCOUNTABLE_RECEIPT_PREDICATE} THEN (p."amountCents"::bigint - COALESCE(r."refundedCents",'0')::bigint)::text ELSE '0' END AS "netCents",
       (${ADMIN_SALE_RECEIVED_PREDICATE} AND NOT ${ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE}) AS "receivedAmountKnown",
       (${ADMIN_SALE_HAS_AMOUNT_MISMATCH_EVIDENCE}) AS "hasAmountMismatchEvidence",
       EXISTS (
         SELECT 1 FROM "BillingPaymentRefund" external_refund
         WHERE external_refund."paymentOrderId" = p.id
           AND external_refund.status = 'DONE'
           AND external_refund."providerRefundId" IS NULL
           AND external_refund."providerPaymentId" = p."providerPaymentId"
           AND external_refund."amountCents" = p."amountCents"
           AND external_refund."idempotencyKey" LIKE 'asaas-refund-no-id-v1:%'
           AND external_refund.reason = 'Asaas full refund confirmed without a refund ID'
           AND external_refund."completedAt" IS NOT NULL
       ) AS "hasExternalFullRefundWithoutId"
     FROM "BillingPaymentOrder" p LEFT JOIN "Guilds" g ON g."guildID" = p."guildId"
     LEFT JOIN "BillingSubscription" s ON s.id = p."subscriptionId"
     LEFT JOIN refunds r ON r."paymentOrderId" = p.id
     WHERE p.id = $1 AND p.provider = 'ASAAS' AND p.environment = $2`, [orderId, environment],
  );
  if (!order.rowCount) return null;

  const [timeline, audit, refunds] = await Promise.all([
    databasePool.query(
      `SELECT ('timeline:' || t.id::text) AS key, 'timeline' AS source,
         COALESCE(t."occurredAt", t."recordedAt") AS "occurredAt", t.type::text AS kind,
         t."fromStatus", t."toStatus", t."providerEventType", t.reason, t."actorDiscordUserId",
         t."webhookEventId", t."refundId", w.status::text AS "webhookStatus",
         w."externalEventId", w."providerPaymentId", w."providerQrCodeId", w."receivedAt" AT TIME ZONE 'UTC' AS "receivedAt"
       FROM "BillingPaymentTimelineEntry" t
       LEFT JOIN "BillingWebhookEvent" w ON w.id = t."webhookEventId" AND w."paymentOrderId" = t."paymentOrderId"
       WHERE t."paymentOrderId" = $1
       UNION ALL
       SELECT ('webhook:' || w.id::text) AS key, 'webhook' AS source,
         COALESCE(w."providerEventAt", w."processedAt" AT TIME ZONE 'UTC', w."receivedAt" AT TIME ZONE 'UTC') AS "occurredAt",
         'WEBHOOK' AS kind, NULL::text AS "fromStatus", NULL::text AS "toStatus",
         w."providerEventType", NULL::text AS reason, NULL::text AS "actorDiscordUserId",
         w.id AS "webhookEventId", NULL::int AS "refundId", w.status::text AS "webhookStatus",
         w."externalEventId", w."providerPaymentId", w."providerQrCodeId", w."receivedAt" AT TIME ZONE 'UTC' AS "receivedAt"
       FROM "BillingWebhookEvent" w
       WHERE w."paymentOrderId" = $1 AND NOT EXISTS (
         SELECT 1 FROM "BillingPaymentTimelineEntry" t WHERE t."paymentOrderId" = $1 AND t."webhookEventId" = w.id
       )
       ORDER BY "occurredAt" DESC NULLS LAST LIMIT 100`, [orderId],
    ),
    databasePool.query(
      `SELECT id, action, reason, "actorDiscordUserId", "createdAt" AT TIME ZONE 'UTC' AS "createdAt",
         "afterState"->>'webhookEventId' AS "webhookEventId", "afterState"->>'externalEventId' AS "externalEventId"
       FROM "AdminAuditLog"
       WHERE "targetGuildId" = $2 AND (
         "beforeState"->>'orderId' = $1 OR "afterState"->>'orderId' = $1 OR metadata->>'orderId' = $1 OR
         "beforeState"->>'paymentOrderId' = $1 OR "afterState"->>'paymentOrderId' = $1 OR metadata->>'paymentOrderId' = $1
       )
       ORDER BY "createdAt" DESC LIMIT 100`, [orderId, order.rows[0].guildId],
    ),
    databasePool.query(
      `SELECT id, "amountCents", currency, status::text AS status, "providerRefundId", reason,
         "requestedByDiscordUserId", "requestedAt", "processedAt", "completedAt", "failedAt"
       FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 ORDER BY "requestedAt" DESC, id DESC`, [orderId],
    ),
  ]);
  const entries = [
    ...timeline.rows,
    ...audit.rows.map((entry) => ({ ...entry, key: `audit:${entry.id}`, source: "audit", occurredAt: entry.createdAt, kind: entry.action })),
  ].sort((left, right) => new Date(right.occurredAt).getTime() - new Date(left.occurredAt).getTime()).slice(0, 150);
  return { order: withAsaasPaymentAdminUrl(order.rows[0] as typeof order.rows[number] & { paymentMethod: string; environment: string; invoiceNumber: string | null }), refunds: refunds.rows, timeline: entries };
}

export async function getAdminRecentAuditLogs(limit = 100) {
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 200);
  const result = await databasePool.query(
    `SELECT "actorDiscordUserId", "targetGuildId", action, reason, "createdAt", metadata
     FROM "AdminAuditLog"
     ORDER BY "createdAt" DESC
     LIMIT $1`,
    [safeLimit],
  );
  return result.rows;
}

export async function getAdminRecentEvents(limit = 20) {
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 20);
  const result = await databasePool.query<{
    id: number;
    guildId: string;
    guildName: string | null;
    eventName: string;
    status: string;
    createdAt: Date;
    startTime: string | null;
    endTime: string | null;
    totalValue: string | null;
    guildFeeValue: string | null;
    sellerFeeValue: string | null;
    participants: Array<{
      userId: string;
      percentage: number;
      totalTime: string;
      joinTime: string | null;
      valueEvent: string;
    }>;
  }>(
    `WITH recent_events AS (
       SELECT e.id, e."guildId", g."guildName", e."eventName", e.status,
              e."createdAt" AT TIME ZONE 'UTC' AS "createdAt",
              e."startTime"::text AS "startTime", e."endTime"::text AS "endTime",
              e."totalValue"::text AS "totalValue", e."guildFeeValue"::text AS "guildFeeValue",
              e."sellerFeeValue"::text AS "sellerFeeValue"
       FROM "Event" e
       LEFT JOIN "Guilds" g ON g."guildID" = e."guildId"
       ORDER BY e."createdAt" DESC, e.id DESC
       LIMIT $1
     )
     SELECT e.*,
       COALESCE(json_agg(json_build_object(
         'userId', p."userId",
         'percentage', p.percentage,
         'totalTime', COALESCE(p."totalTime", 0)::text,
         'joinTime', p."joinTime"::text,
         'valueEvent', p."valueEvent"::text
       ) ORDER BY p.id) FILTER (WHERE p.id IS NOT NULL), '[]'::json) AS participants
     FROM recent_events e
     LEFT JOIN "Participant" p ON p."eventId" = e.id
     GROUP BY e.id, e."guildId", e."guildName", e."eventName", e.status, e."createdAt",
       e."startTime", e."endTime", e."totalValue", e."guildFeeValue", e."sellerFeeValue"
     ORDER BY e."createdAt" DESC, e.id DESC`,
    [safeLimit],
  );
  const now = Date.now();
  return result.rows.map((event) => ({
    ...event,
    durationMs: event.startTime === null
      ? null
      : (() => {
          const endTime = event.endTime ?? (event.status === "started" ? String(now) : null);
          if (endTime === null) return null;
          const duration = Number(endTime) - Number(event.startTime);
          return Number.isFinite(duration) ? Math.max(0, duration) : null;
        })(),
    participants: event.participants.map((participant) => ({
      ...participant,
      totalTime: Number(participant.totalTime) + (event.status === "started" && participant.joinTime !== null
        ? Math.max(0, now - Number(participant.joinTime)) : 0),
      status: event.status === "started"
        ? participant.joinTime !== null ? "participating" : "left"
        : event.status === "pending" ? "waiting" : "completed",
    })),
  }));
}

export async function getAdminGuilds(filters: AdminGuildFilters = {}) {
  const page = pageValue(filters.page, 1, 10_000);
  const pageSize = pageValue(filters.pageSize, 25, 100);
  const applicationId = currentApplicationId();
  const values: unknown[] = [applicationId];
  const where: string[] = [];

  if (filters.query?.trim()) {
    values.push(`%${filters.query.trim()}%`);
    where.push(`(base."guildId" ILIKE $${values.length} OR base."guildName" ILIKE $${values.length})`);
  }
  if (filters.status && filters.status !== "all") {
    if (filters.status === "configured") where.push(`base.configured = true`);
    if (filters.status === "installed") where.push(`base.installed = true AND base.configured = false`);
    if (filters.status === "absent") where.push(`base.installed = false AND base.configured = false`);
  }
  if (filters.plan && filters.plan !== "all" && filters.plan !== "FREE") {
    values.push(filters.plan);
    where.push(`base.plan = $${values.length}`);
  }
  if (filters.plan === "FREE") where.push(`base.plan IS NULL`);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  values.push(pageSize, (page - 1) * pageSize);

  const sql = `WITH installations AS (
      SELECT "guildId", "guildName", "installedAt", "lastSeenAt"
      FROM "BotGuildInstallation"
      WHERE "applicationId" = $1
    ), base AS (
      SELECT COALESCE(g."guildID", i."guildId") AS "guildId",
             COALESCE(g."guildName", i."guildName") AS "guildName",
             g."language" AS language,
             (g."guildID" IS NOT NULL) AS configured,
             (i."guildId" IS NOT NULL) AS installed,
             sub.product AS plan,
             sub.status AS "subscriptionStatus",
             sub."currentPeriodEnd" AT TIME ZONE 'UTC' AS "validUntil"
      FROM "Guilds" g
      FULL OUTER JOIN installations i ON i."guildId" = g."guildID"
      LEFT JOIN LATERAL (
        SELECT product, status, "currentPeriodEnd"
        FROM "BillingSubscription"
        WHERE "guildId" = COALESCE(g."guildID", i."guildId")
          AND status IN ('ACTIVE','TRIALING')
          AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (now() AT TIME ZONE 'UTC'))
        ORDER BY "createdAt" DESC LIMIT 1
      ) sub ON true
      WHERE g."guildID" IS NOT NULL OR i."guildId" IS NOT NULL
    )
    SELECT *, count(*) OVER() AS "totalCount"
    FROM base ${whereSql}
    ORDER BY configured DESC, installed DESC, "guildName" NULLS LAST, "guildId"
    LIMIT $${values.length - 1} OFFSET $${values.length}`;
  const result = await databasePool.query<AdminGuildListItem & { totalCount: string }>(sql, values);
  const total = Number(result.rows[0]?.totalCount ?? 0);
  return {
    guilds: result.rows.map((row) => Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== "totalCount"),
    ) as AdminGuildListItem),
    page,
    pageSize,
    total,
  };
}

export async function getAdminGuildDetail(guildId: string) {
  const guild = await databasePool.query(
    `WITH installations AS (
       SELECT "guildId", "guildName", "installedAt", "lastSeenAt"
       FROM "BotGuildInstallation"
       WHERE "applicationId" = $2
     )
     SELECT COALESCE(g."guildID", i."guildId") AS id, COALESCE(g."guildName", i."guildName") AS "guildName", g.language, g."newEventChannelID", g."newEventMessageID",
            i."installedAt", i."lastSeenAt"
     FROM "Guilds" g
     FULL OUTER JOIN installations i ON i."guildId" = g."guildID"
     WHERE COALESCE(g."guildID", i."guildId") = $1`,
    [guildId, currentApplicationId()],
  );
  if (!guild.rowCount) return null;

  const [billing, subscriptions, audit] = await Promise.all([
    getDashboardBillingState(guildId),
    databasePool.query(`SELECT s.*, COALESCE((s.metadata->>'durationMonths')::int, p."durationMonths") AS "durationMonths", s."currentPeriodStart" AT TIME ZONE 'UTC' AS "currentPeriodStart", s."currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd", s."createdAt" AT TIME ZONE 'UTC' AS "createdAt", s."updatedAt" AT TIME ZONE 'UTC' AS "updatedAt" FROM "BillingSubscription" s LEFT JOIN "BillingPaymentOrder" p ON p.id::text = s.metadata->>'orderId' WHERE s."guildId" = $1 ORDER BY s."createdAt" DESC LIMIT 100`, [guildId]),
    databasePool.query(`SELECT * FROM "AdminAuditLog" WHERE "targetGuildId" = $1 ORDER BY "createdAt" DESC LIMIT 100`, [guildId]),
  ]);
  // Webhook events are not linked to a guild in the current schema. Returning
  // them here would incorrectly present global payment activity as this guild's
  // history. The backoffice sales screen is the only global webhook view.
  return { guild: guild.rows[0], billing, subscriptions: subscriptions.rows, webhookEvents: [], audit: audit.rows };
}

function manualSubscriptionReference(guildId: string) {
  return `manual:${guildId}:${randomUUID()}`;
}

export type ManualPlanInput = {
  action: AdminManualAction;
  product?: AdminProduct;
  durationDays?: number;
  reason: string;
};

export function parseManualPlanInput(value: unknown): ManualPlanInput | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const action = input.action;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const product = input.product;
  const durationDays = typeof input.durationDays === "number" ? input.durationDays : Number(input.durationDays);
  if (!ADMIN_MANUAL_ACTIONS.includes(action as AdminManualAction) || !reason || reason.length > 500) return null;
  if (action === "revoke" || action === "revoke_trial" || action === "end_premium") return { action: action as AdminManualAction, reason };
  if (action === "extend") {
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) return null;
    return { action: action as AdminManualAction, durationDays, reason };
  }
  if (product !== "BUNDLE" || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) return null;
  return { action: action as AdminManualAction, product: product as AdminProduct, durationDays, reason };
}

type TransactionClient = { query: typeof databasePool.query };
// Legacy billing columns contain UTC wall-clock timestamps without timezone.
function utcTimestamp(value: Date) { return value.toISOString().replace(/Z$/, ""); }

export type AdminSaleActionInput =
  | { action: "approve"; reason: string }
  | { action: "resolve"; note: string }
  | { action: "close_uncertain"; reason: string; confirmed: true }
  | { action: "refund"; reason: string; amountCents: number; idempotencyKey: string };

function requiredActionText(value: unknown, maxLength: number) {
  if (typeof value !== "string") throw new Error("invalid_action_input");
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) throw new Error("invalid_action_input");
  return normalized;
}

async function insertPaymentTimeline(client: TransactionClient, values: {
  orderId: string; type: "ADMIN_ACTION" | "REFUND"; reason: string; actor: string;
  fromStatus: string | null; toStatus: string | null; refundId?: number | null; metadata?: unknown;
}) {
  await client.query(
    `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId", type, "occurredAt", "fromStatus", "toStatus", reason, "actorDiscordUserId", "refundId", metadata)
     VALUES ($1,$2,NOW(),$3,$4,$5,$6,$7,$8::jsonb)`,
    [values.orderId, values.type, values.fromStatus, values.toStatus, values.reason, values.actor, values.refundId ?? null, JSON.stringify(values.metadata ?? {})],
  );
}

async function insertSaleAudit(client: TransactionClient, values: {
  orderId: string; guildId: string; actor: string; action: string; reason: string; before: unknown; after: unknown; metadata?: unknown;
}) {
  await client.query(
    `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "beforeState", "afterState", metadata)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
    [values.actor, values.guildId, values.action, values.reason, JSON.stringify(values.before), JSON.stringify(values.after), JSON.stringify({ orderId: values.orderId, ...(values.metadata && typeof values.metadata === "object" ? values.metadata : {}) })],
  );
}

/** Executes owner sales decisions using the same guild billing lock as automatic billing. */
export async function performAdminSaleAction(orderId: string, input: AdminSaleActionInput, actorDiscordUserId: string) {
  const environment = configuredAsaasEnvironment();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    if (input.action === "refund") {
      const key = requiredActionText(input.idempotencyKey, 100);
      const prior = await client.query<{ id: number; paymentOrderId: string; amountCents: number; reason: string | null; status: string }>(
        `SELECT id, "paymentOrderId", "amountCents", reason, status::text AS status FROM "BillingPaymentRefund" WHERE "idempotencyKey" = $1`, [key],
      );
      if (prior.rowCount) {
        const existing = prior.rows[0];
        if (existing.paymentOrderId !== orderId || existing.amountCents !== input.amountCents || existing.reason !== input.reason.trim()) throw new Error("idempotency_conflict");
        await client.query("COMMIT");
        return { action: "refund" as const, refundId: existing.id, status: existing.status, reused: true, submitProvider: existing.status === "REQUESTED" };
      }
    }
    const identity = await client.query<{ guildId: string }>(`SELECT "guildId" FROM "BillingPaymentOrder" WHERE id = $1 AND provider = 'ASAAS' AND environment = $2`, [orderId, environment]);
    if (!identity.rowCount) throw new Error("order_not_found");
    const guildId = identity.rows[0].guildId;
    await lockGuildBilling(client, guildId);
    await client.query(`SELECT "guildID" FROM "Guilds" WHERE "guildID" = $1 FOR UPDATE`, [guildId]);
    const selected = await client.query<{
      id: string; guildId: string; discordUserId: string; durationMonths: number; amountCents: number;
      status: string; reviewState: string | null; providerPaymentId: string | null; providerCheckoutId: string | null; providerQrCodeId: string | null; paidAt: Date | null;
    }>(`SELECT id, "guildId", "discordUserId", "durationMonths", "amountCents", status, "reviewState"::text AS "reviewState", "providerPaymentId", "providerCheckoutId", "providerQrCodeId", "paidAt"
        FROM "BillingPaymentOrder" WHERE id = $1 AND provider = 'ASAAS' AND environment = $2 FOR UPDATE`, [orderId, environment]);
    if (!selected.rowCount) throw new Error("order_not_found");
    const order = selected.rows[0];

    if (input.action === "close_uncertain") {
      if (input.confirmed !== true) throw new Error("invalid_action_input");
      const reason = requiredActionText(input.reason, 500);
      if (order.status !== "UNCERTAIN" || order.providerCheckoutId !== null || order.providerPaymentId !== null || order.providerQrCodeId !== null || order.paidAt !== null || order.reviewState === "OPEN") {
        throw new Error("uncertain_order_not_eligible");
      }
      const changed = await client.query<{ status: string }>(
        `UPDATE "BillingPaymentOrder"
         SET status = 'EXPIRED', "updatedAt" = NOW()
         WHERE id = $1 AND status = 'UNCERTAIN' AND "providerCheckoutId" IS NULL AND "providerPaymentId" IS NULL AND "providerQrCodeId" IS NULL AND "paidAt" IS NULL AND "reviewState" IS DISTINCT FROM 'OPEN'
         RETURNING status`, [orderId],
      );
      if (!changed.rowCount) throw new Error("uncertain_order_not_eligible");
      await insertPaymentTimeline(client, { orderId, type: "ADMIN_ACTION", reason: "UNCERTAIN_ORDER_CLOSED", actor: actorDiscordUserId, fromStatus: "UNCERTAIN", toStatus: "EXPIRED", metadata: { reason } });
      await insertSaleAudit(client, { orderId, guildId, actor: actorDiscordUserId, action: "ASAAS_UNCERTAIN_ORDER_CLOSED", reason, before: { status: "UNCERTAIN", providerCheckoutId: null, providerPaymentId: null }, after: { status: "EXPIRED", providerCheckoutId: null, providerPaymentId: null } });
      await client.query("COMMIT");
      return { action: "close_uncertain" as const, status: "EXPIRED", reused: false };
    }

    if (input.action === "approve" || input.action === "resolve") {
      const inflight = await client.query(`SELECT id FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND status IN ('REQUESTED','PROCESSING') FOR UPDATE`, [orderId]);
      if (inflight.rowCount) throw new Error("refund_in_progress");
    }

    if (input.action === "approve") {
      const reason = requiredActionText(input.reason, 500);
      if (order.reviewState === "APPROVED") {
        const priorSubscription = await client.query<{ id: number }>(`SELECT id FROM "BillingSubscription" WHERE provider = 'ASAAS' AND "externalSubscriptionId" = $1`, [`payment:${orderId}`]);
        if (priorSubscription.rowCount) { await client.query("COMMIT"); return { action: "approve" as const, subscriptionId: priorSubscription.rows[0].id, reused: true }; }
      }
      if (order.reviewState !== "OPEN") throw new Error("review_not_open");
      if (order.status !== "PAID" || !order.paidAt || !order.providerPaymentId) throw new Error("payment_not_eligible");
      if (await hasActivePremium(client, guildId)) throw new Error("active_premium");
      const currentPeriodStart = new Date();
      const currentPeriodEnd = new Date(currentPeriodStart);
      const day = currentPeriodEnd.getUTCDate();
      currentPeriodEnd.setUTCDate(1);
      currentPeriodEnd.setUTCMonth(currentPeriodEnd.getUTCMonth() + order.durationMonths);
      currentPeriodEnd.setUTCDate(Math.min(day, new Date(Date.UTC(currentPeriodEnd.getUTCFullYear(), currentPeriodEnd.getUTCMonth() + 1, 0)).getUTCDate()));
      const durationDays = Math.round((currentPeriodEnd.getTime() - currentPeriodStart.getTime()) / 86_400_000);
      const subscription = await client.query<{ id: number }>(
        `INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", metadata, "updatedAt")
         VALUES ($1,'BUNDLE','ASAAS','ACTIVE',$2,$3,$4,$5,$6::jsonb,$3) RETURNING id`,
        [guildId, `payment:${orderId}`, utcTimestamp(currentPeriodStart), utcTimestamp(currentPeriodEnd), order.discordUserId, JSON.stringify({ orderId, paymentId: order.providerPaymentId, durationMonths: order.durationMonths, durationDays, approvedBy: actorDiscordUserId })],
      );
      await client.query(`UPDATE "BillingPaymentOrder" SET "reviewState" = 'APPROVED', "resolutionNote" = $2, "reviewedAt" = NOW(), "reviewedBy" = $3, "updatedAt" = NOW() WHERE id = $1`, [orderId, reason, actorDiscordUserId]);
      await insertPaymentTimeline(client, { orderId, type: "ADMIN_ACTION", reason: "REVIEW_APPROVED_PLAN", actor: actorDiscordUserId, fromStatus: order.status, toStatus: order.status, metadata: { subscriptionId: subscription.rows[0].id } });
      await insertSaleAudit(client, { orderId, guildId, actor: actorDiscordUserId, action: "ASAAS_REVIEW_APPROVED_PLAN", reason, before: { reviewState: "OPEN", status: order.status }, after: { reviewState: "APPROVED", status: order.status, subscriptionId: subscription.rows[0].id }, metadata: { durationMonths: order.durationMonths } });
      await client.query("COMMIT");
      return { action: "approve" as const, subscriptionId: subscription.rows[0].id, reused: false };
    }

    if (input.action === "resolve") {
      const note = requiredActionText(input.note, 1000);
      if (order.reviewState === "RESOLVED") { await client.query("COMMIT"); return { action: "resolve" as const, reused: true }; }
      if (order.reviewState !== "OPEN") throw new Error("review_not_open");
      await client.query(`UPDATE "BillingPaymentOrder" SET "reviewState" = 'RESOLVED', "resolutionNote" = $2, "reviewedAt" = NOW(), "reviewedBy" = $3, "updatedAt" = NOW() WHERE id = $1`, [orderId, note, actorDiscordUserId]);
      await insertPaymentTimeline(client, { orderId, type: "ADMIN_ACTION", reason: "REVIEW_RESOLVED", actor: actorDiscordUserId, fromStatus: order.status, toStatus: order.status });
      await insertSaleAudit(client, { orderId, guildId, actor: actorDiscordUserId, action: "ASAAS_REVIEW_RESOLVED", reason: note, before: { reviewState: "OPEN", status: order.status }, after: { reviewState: "RESOLVED", status: order.status } });
      await client.query("COMMIT");
      return { action: "resolve" as const, reused: false };
    }

    const reason = requiredActionText(input.reason, 500);
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > 2_147_483_647) throw new Error("invalid_refund_amount");
    if (order.reviewState !== "OPEN") throw new Error("review_not_open");
    if (!order.paidAt || !order.providerPaymentId || !["PAID", "PARTIALLY_REFUNDED"].includes(order.status)) throw new Error("payment_not_eligible");
    const mismatch = await client.query(`SELECT EXISTS (SELECT 1 FROM "BillingPaymentTimelineEntry" WHERE "paymentOrderId" = $1 AND reason = 'AMOUNT_MISMATCH') AS mismatch`, [orderId]);
    if (mismatch.rows[0]?.mismatch) throw new Error("amount_mismatch_not_refundable");
    const previous = await client.query<{ reservedCents: string }>(
      `SELECT COALESCE(SUM("amountCents"),0)::text AS "reservedCents" FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND status IN ('DONE','REQUESTED','PROCESSING')`, [orderId],
    );
    const reserved = BigInt(previous.rows[0]?.reservedCents ?? "0");
    if (reserved + BigInt(input.amountCents) > BigInt(order.amountCents)) throw new Error("refund_limit_exceeded");
    const inflight = await client.query(`SELECT 1 FROM "BillingPaymentRefund" WHERE "paymentOrderId" = $1 AND status IN ('REQUESTED','PROCESSING') LIMIT 1 FOR UPDATE`, [orderId]);
    if (inflight.rowCount) throw new Error("refund_in_progress");
    const key = requiredActionText(input.idempotencyKey, 100);
    const refund = await client.query<{ id: number }>(
      `INSERT INTO "BillingPaymentRefund" ("paymentOrderId", "idempotencyKey", "amountCents", status, "providerPaymentId", reason, "requestedByDiscordUserId", "requestedAt", "updatedAt")
       VALUES ($1,$2,$3,'REQUESTED',$4,$5,$6,NOW(),NOW()) RETURNING id`,
      [orderId, key, input.amountCents, order.providerPaymentId, reason, actorDiscordUserId],
    );
    await insertPaymentTimeline(client, { orderId, type: "REFUND", reason: "REFUND_REQUESTED", actor: actorDiscordUserId, fromStatus: order.status, toStatus: order.status, refundId: refund.rows[0].id, metadata: { amountCents: input.amountCents } });
    await insertSaleAudit(client, { orderId, guildId, actor: actorDiscordUserId, action: "ASAAS_REFUND_REQUESTED", reason, before: { status: order.status }, after: { status: "REQUESTED", refundId: refund.rows[0].id }, metadata: { amountCents: input.amountCents } });
    await client.query("COMMIT");
    return { action: "refund" as const, refundId: refund.rows[0].id, status: "REQUESTED", reused: false, submitProvider: true, providerPaymentId: order.providerPaymentId, environment };
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: unknown })?.code === "23505" && input.action === "refund") throw new Error("idempotency_conflict");
    throw error;
  } finally { client.release(); }
}

type EntitlementSnapshot = {
  feature: string;
  source: string;
  subscriptionId: number | null;
  active: boolean;
  validUntil: Date | null;
};

type ManualSubscription = { id: number; metadata: unknown };

async function snapshotManualState(client: TransactionClient, guildId: string) {
  const [subscriptions, entitlements] = await Promise.all([
    client.query(`SELECT s.*, s."currentPeriodStart" AT TIME ZONE 'UTC' AS "currentPeriodStart", s."currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd", s."createdAt" AT TIME ZONE 'UTC' AS "createdAt", s."updatedAt" AT TIME ZONE 'UTC' AS "updatedAt" FROM "BillingSubscription" s WHERE s."guildId" = $1 AND s."provider" = 'INTERNAL' AND (s.metadata->>'manual') = 'true' ORDER BY s."createdAt" DESC`, [guildId]),
    client.query(`SELECT *, "validUntil" AT TIME ZONE 'UTC' AS "validUntil", "createdAt" AT TIME ZONE 'UTC' AS "createdAt", "updatedAt" AT TIME ZONE 'UTC' AS "updatedAt" FROM "GuildEntitlement" WHERE "guildId" = $1 AND "source" = 'MANUAL' ORDER BY feature`, [guildId]),
  ]);
  return { subscriptions: subscriptions.rows, entitlements: entitlements.rows };
}

async function snapshotEntitlements(client: TransactionClient, guildId: string, features?: string[]) {
  const result = await client.query<EntitlementSnapshot>(
    features?.length
      ? `SELECT feature::text AS feature, source::text AS source, "subscriptionId", active, "validUntil" AT TIME ZONE 'UTC' AS "validUntil"
         FROM "GuildEntitlement" WHERE "guildId" = $1 AND feature = ANY($2::"BillingFeature"[]) FOR UPDATE`
      : `SELECT feature::text AS feature, source::text AS source, "subscriptionId", active, "validUntil" AT TIME ZONE 'UTC' AS "validUntil"
         FROM "GuildEntitlement" WHERE "guildId" = $1 FOR UPDATE`,
    features?.length ? [guildId, features] : [guildId],
  );
  return result.rows;
}

function readOverrideSnapshot(metadata: unknown): EntitlementSnapshot[] {
  if (!metadata || typeof metadata !== "object") return [];
  const value = (metadata as { overrideSnapshot?: unknown }).overrideSnapshot;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is EntitlementSnapshot => Boolean(item) && typeof item === "object" && typeof (item as { feature?: unknown }).feature === "string");
}

async function restoreManualOverride(client: TransactionClient, guildId: string, metadata: unknown) {
  const snapshot = readOverrideSnapshot(metadata);
  // Remove only entries genuinely owned by the manual override. An external
  // provider is never deleted or expired by an admin action.
  await client.query(`DELETE FROM "GuildEntitlement" WHERE "guildId" = $1 AND source = 'MANUAL'`, [guildId]);
  for (const entitlement of snapshot) {
    await client.query(
      `INSERT INTO "GuildEntitlement" ("guildId", feature, source, "subscriptionId", active, "validUntil", "updatedAt")
       VALUES ($1, $2::"BillingFeature", $3::"BillingEntitlementSource", $4, $5, $6, NOW() AT TIME ZONE 'UTC')
       ON CONFLICT ("guildId", feature) DO UPDATE SET
         source = EXCLUDED.source, "subscriptionId" = EXCLUDED."subscriptionId", active = EXCLUDED.active,
         "validUntil" = EXCLUDED."validUntil", "updatedAt" = NOW() AT TIME ZONE 'UTC'`,
      [guildId, entitlement.feature, entitlement.source, entitlement.subscriptionId, entitlement.active, entitlement.validUntil ? utcTimestamp(new Date(entitlement.validUntil)) : null],
    );
  }
}

async function activeManualSubscription(client: TransactionClient, guildId: string) {
  const result = await client.query<ManualSubscription>(
    `SELECT id, metadata FROM "BillingSubscription"
     WHERE "guildId" = $1 AND provider = 'INTERNAL' AND (metadata->>'manual') = 'true'
       AND status IN ('ACTIVE', 'TRIALING')
       AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC'))
     ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`,
    [guildId],
  );
  return result.rows[0] ?? null;
}

async function restoreAndExpireManualSubscription(client: TransactionClient, guildId: string, subscription: ManualSubscription, now: Date) {
  await restoreManualOverride(client, guildId, subscription.metadata);
  await client.query(
    `UPDATE "BillingSubscription"
     SET status = 'EXPIRED', "currentPeriodEnd" = $2, "updatedAt" = $2
     WHERE id = $1`,
    [subscription.id, utcTimestamp(now)],
  );
}

export async function applyManualPlanChange(guildId: string, input: ManualPlanInput, actorDiscordUserId: string) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);
    const guild = await client.query('SELECT "guildID" FROM "Guilds" WHERE "guildID" = $1 FOR UPDATE', [guildId]);
    if (!guild.rowCount) throw new Error("Guild is not configured.");
    let before: unknown = await snapshotManualState(client, guildId);
    const now = new Date();
    let after: unknown;

    if (!["revoke", "revoke_trial", "end_premium"].includes(input.action)) {
      const open = await client.query(`SELECT 1 FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') LIMIT 1`, [guildId]);
      if (open.rowCount) throw new Error("pending_payment");
      const paid = await client.query(`SELECT 1 FROM "BillingSubscription" WHERE "guildId" = $1 AND provider IN ('ASAAS','STRIPE') AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} > (NOW() AT TIME ZONE 'UTC')) LIMIT 1`, [guildId]);
      if (paid.rowCount) throw new Error("active_paid_plan");
    }
    if (input.action === "end_premium") {
      const subscriptions = await client.query(`SELECT id, product, provider, status, "externalSubscriptionId", "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd" FROM "BillingSubscription" WHERE "guildId" = $1 AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} > (NOW() AT TIME ZONE 'UTC')) FOR UPDATE`, [guildId]);
      const entitlements = await snapshotEntitlements(client, guildId);
      const activeEntitlements = entitlements.filter((item) => item.active && (item.feature === 'EVENTS' || item.feature === 'KILLBOARD') && (!item.validUntil || item.validUntil > now));
      if (!subscriptions.rowCount && !activeEntitlements.length) throw new Error("no_active_premium");
      before = { subscriptions: subscriptions.rows, entitlements };
      await client.query(`UPDATE "BillingSubscription" SET status = 'EXPIRED', "currentPeriodEnd" = NOW() AT TIME ZONE 'UTC', "updatedAt" = NOW() AT TIME ZONE 'UTC' WHERE "guildId" = $1 AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} > (NOW() AT TIME ZONE 'UTC'))`, [guildId]);
      await client.query(`UPDATE "GuildEntitlement" SET active = false, "updatedAt" = NOW() AT TIME ZONE 'UTC' WHERE "guildId" = $1 AND active = true`, [guildId]);
      after = { status: 'EXPIRED', refunded: false, endedSubscriptionIds: subscriptions.rows.map((row) => row.id) };
    } else if (input.action === "revoke_trial") {
      const trial = await client.query<{ id: number; currentPeriodEnd: Date | null }>(`SELECT id, "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd" FROM "BillingSubscription" WHERE "guildId" = $1 AND provider = 'INTERNAL' AND "externalSubscriptionId" = $2 AND status = 'TRIALING' AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC')) FOR UPDATE`, [guildId, `trial:${guildId}`]);
      if (!trial.rowCount) throw new Error("no_active_trial");
      before = { trialSubscriptionId: trial.rows[0].id, status: 'TRIALING', validUntil: trial.rows[0].currentPeriodEnd };
      await client.query(`UPDATE "BillingSubscription" SET status = 'EXPIRED', "currentPeriodEnd" = NOW() AT TIME ZONE 'UTC', "updatedAt" = NOW() AT TIME ZONE 'UTC' WHERE id = $1`, [trial.rows[0].id]);
      await client.query(`UPDATE "GuildEntitlement" SET active = false, "updatedAt" = NOW() AT TIME ZONE 'UTC' WHERE "subscriptionId" = $1 AND source = 'TRIAL'`, [trial.rows[0].id]);
      after = { trialSubscriptionId: trial.rows[0].id, status: 'EXPIRED', trialUsed: true };
    } else if (input.action === "revoke") {
      const manual = await activeManualSubscription(client, guildId);
      if (!manual) throw new Error("no_active_manual_plan");
      await restoreAndExpireManualSubscription(client, guildId, manual, now);
      after = await snapshotManualState(client, guildId);
    } else if (input.action === "extend") {
      const subscription = await client.query<{ id: number; currentPeriodEnd: Date | null }>(`SELECT id, "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd" FROM "BillingSubscription" WHERE "guildId" = $1 AND "provider" = 'INTERNAL' AND (metadata->>'manual') = 'true' AND "status" = 'ACTIVE' AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC')) ORDER BY "currentPeriodEnd" DESC NULLS LAST LIMIT 1 FOR UPDATE`, [guildId]);
      if (!subscription.rowCount) throw new Error("no_active_manual_plan");
      const base = subscription.rows[0].currentPeriodEnd && subscription.rows[0].currentPeriodEnd > now ? subscription.rows[0].currentPeriodEnd : now;
      const validUntil = new Date(base.getTime() + input.durationDays! * 86_400_000);
      await client.query(`UPDATE "BillingSubscription" SET "currentPeriodEnd" = $2, "updatedAt" = $3 WHERE id = $1`, [subscription.rows[0].id, utcTimestamp(validUntil), utcTimestamp(now)]);
      await client.query(`UPDATE "GuildEntitlement" SET "validUntil" = $2, "updatedAt" = $3 WHERE "subscriptionId" = $1 AND "source" = 'MANUAL'`, [subscription.rows[0].id, utcTimestamp(validUntil), utcTimestamp(now)]);
      after = await snapshotManualState(client, guildId);
    } else {
      const validUntil = new Date(now.getTime() + input.durationDays! * 86_400_000);
      const existingManual = await activeManualSubscription(client, guildId);
      if (existingManual) await restoreAndExpireManualSubscription(client, guildId, existingManual, now);
      // Save the external entitlement state before this manual override takes
      // ownership of only the features supplied by the selected product.
      const overrideSnapshot = await snapshotEntitlements(client, guildId, FEATURES[input.product!]);
      const inserted = await client.query<{ id: number }>(`INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", metadata, "updatedAt") VALUES ($1, $2::"BillingProduct", 'INTERNAL', 'ACTIVE', $3, $4, $5, $6, $7::jsonb, $4) RETURNING id`, [guildId, input.product, manualSubscriptionReference(guildId), utcTimestamp(now), utcTimestamp(validUntil), actorDiscordUserId, JSON.stringify({ manual: true, action: input.action, reason: input.reason, overrideSnapshot })]);
      for (const feature of FEATURES[input.product!]) {
        await client.query(`INSERT INTO "GuildEntitlement" ("guildId", feature, source, "subscriptionId", active, "validUntil", "updatedAt") VALUES ($1, $2::"BillingFeature", 'MANUAL', $3, true, $4, $5) ON CONFLICT ("guildId", feature) DO UPDATE SET source = 'MANUAL', "subscriptionId" = EXCLUDED."subscriptionId", active = true, "validUntil" = EXCLUDED."validUntil", "updatedAt" = EXCLUDED."updatedAt"`, [guildId, feature, inserted.rows[0].id, utcTimestamp(validUntil), utcTimestamp(now)]);
      }
      after = await snapshotManualState(client, guildId);
    }
    await client.query(`INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "beforeState", "afterState", metadata) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)`, [actorDiscordUserId, guildId, `manual_plan_${input.action}`, input.reason, JSON.stringify(before), JSON.stringify(after), JSON.stringify({ product: input.product, durationDays: input.durationDays })]);
    await client.query("COMMIT");
    return { billing: await getDashboardBillingState(guildId) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
