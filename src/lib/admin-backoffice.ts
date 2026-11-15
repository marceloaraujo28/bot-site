import "server-only";

import { databasePool } from "@/lib/database";
import { getDashboardBillingState, lockGuildBilling, type BillingPlan } from "@/lib/billing";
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

export async function getAdminSales() {
  const [summary, orders] = await Promise.all([
    databasePool.query<{ grossCents: string; paidCount: string; pendingCount: string; reviewCount: string; refundedCount: string }>(
      `SELECT COALESCE(SUM("amountCents") FILTER (WHERE "paidAt" IS NOT NULL), 0) AS "grossCents",
        COUNT(*) FILTER (WHERE "paidAt" IS NOT NULL) AS "paidCount",
        COUNT(*) FILTER (WHERE status IN ('CREATING','PENDING','UNCERTAIN')) AS "pendingCount",
        COUNT(*) FILTER (WHERE status IN ('REVIEW','DISPUTED')) AS "reviewCount",
        COUNT(*) FILTER (WHERE status IN ('REFUNDED','PARTIALLY_REFUNDED')) AS "refundedCount"
       FROM "BillingPaymentOrder" WHERE provider = 'ASAAS' AND environment = $1`, [process.env.ASAAS_ENVIRONMENT === 'production' ? 'production' : 'sandbox']),
    databasePool.query<{ id: string; guildId: string; guildName: string | null; amountCents: number; durationMonths: number; status: string; environment: string; createdAt: Date; paidAt: Date | null }>(
      `SELECT p.id, p."guildId", g."guildName", p."amountCents", p."durationMonths", p.status, p.environment, p."createdAt", p."paidAt"
       FROM "BillingPaymentOrder" p LEFT JOIN "Guilds" g ON g."guildID" = p."guildId"
       WHERE p.provider = 'ASAAS' AND p.environment = $1 ORDER BY p."createdAt" DESC LIMIT 100`, [process.env.ASAAS_ENVIRONMENT === 'production' ? 'production' : 'sandbox']),
  ]);
  return { environment: process.env.ASAAS_ENVIRONMENT === 'production' ? 'production' : 'sandbox', totals: summary.rows[0], orders: orders.rows };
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
      const paid = await client.query(`SELECT 1 FROM "BillingSubscription" WHERE "guildId" = $1 AND provider IN ('ASAAS','STRIPE') AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC')) LIMIT 1`, [guildId]);
      if (paid.rowCount) throw new Error("active_paid_plan");
    }
    if (input.action === "end_premium") {
      const subscriptions = await client.query(`SELECT id, product, provider, status, "externalSubscriptionId", "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd" FROM "BillingSubscription" WHERE "guildId" = $1 AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC')) FOR UPDATE`, [guildId]);
      const entitlements = await snapshotEntitlements(client, guildId);
      const activeEntitlements = entitlements.filter((item) => item.active && (item.feature === 'EVENTS' || item.feature === 'KILLBOARD') && (!item.validUntil || item.validUntil > now));
      if (!subscriptions.rowCount && !activeEntitlements.length) throw new Error("no_active_premium");
      before = { subscriptions: subscriptions.rows, entitlements };
      await client.query(`UPDATE "BillingSubscription" SET status = 'EXPIRED', "currentPeriodEnd" = NOW() AT TIME ZONE 'UTC', "updatedAt" = NOW() AT TIME ZONE 'UTC' WHERE "guildId" = $1 AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC'))`, [guildId]);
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
