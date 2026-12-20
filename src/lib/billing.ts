import { databasePool } from "@/lib/database";
import { paidAccessEndSql } from "@/lib/paid-access-expiry";

type BillingClient = { query: typeof databasePool.query };
export async function lockGuildBilling(client: BillingClient, guildId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`billing:${guildId}`]);
}

export async function hasActivePremium(client: BillingClient, guildId: string) {
  const result = await client.query<{ active: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM "BillingSubscription" WHERE "guildId" = $1 AND product IN ('EVENTS_MARKET', 'KILLBOARD', 'BUNDLE')
      AND status IN ('ACTIVE','TRIALING') AND ("currentPeriodEnd" IS NULL OR ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} > (NOW() AT TIME ZONE 'UTC'))
    UNION ALL
    SELECT 1 FROM "GuildEntitlement" entitlement LEFT JOIN "BillingSubscription" subscription ON subscription.id = entitlement."subscriptionId"
      WHERE entitlement."guildId" = $1 AND entitlement.active = true
      AND entitlement.feature IN ('EVENTS','KILLBOARD') AND (entitlement."validUntil" IS NULL OR ${paidAccessEndSql('entitlement."validUntil"', 'subscription.provider')} > (NOW() AT TIME ZONE 'UTC'))
      AND (entitlement.source = 'MANUAL' OR (subscription.status IN ('ACTIVE','TRIALING') AND (subscription."currentPeriodEnd" IS NULL OR ${paidAccessEndSql('subscription."currentPeriodEnd"', 'subscription.provider')} > (NOW() AT TIME ZONE 'UTC'))))
  ) AS active`, [guildId]);
  return result.rows[0].active;
}

export type BillingPlan = "FREE" | "EVENTS_MARKET" | "KILLBOARD" | "BUNDLE";
export type BillingFeature = "EVENTS" | "MARKET" | "KILLBOARD";
export type BillingUsageMetric = "EVENTS_STARTED" | "MARKET_QUERY" | "KILLBOARD_NOTIFICATION";

export type DashboardBillingState = {
  plan: BillingPlan;
  isTrial: boolean;
  validUntil: string | null;
  features: BillingFeature[];
  trialUsed: boolean;
  paymentPending: boolean;
  recurringSubscription: { id: number; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null } | null;
  usage: Record<BillingUsageMetric, number>;
};

const ACTIVE_STATUSES = ["ACTIVE", "TRIALING"] as const;
const FEATURES_BY_PRODUCT: Record<Exclude<BillingPlan, "FREE">, BillingFeature[]> = {
  EVENTS_MARKET: ["EVENTS", "MARKET"],
  KILLBOARD: ["KILLBOARD"],
  BUNDLE: ["EVENTS", "MARKET", "KILLBOARD"],
};

// Legacy Prisma billing columns are timestamp without time zone and contain UTC.
// Passing JS Dates through pg would encode local time before Postgres discards
// the offset, so send explicit UTC wall-clock strings for those columns.
function utcTimestamp(value: Date) { return value.toISOString().replace(/Z$/, ""); }

function utcDayStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function planFromProducts(products: BillingPlan[]): BillingPlan {
  if (products.includes("BUNDLE")) return "BUNDLE";
  return products[0] ?? "FREE";
}

export async function getDashboardBillingState(guildId: string, now = new Date()): Promise<DashboardBillingState> {
  const periodStartedAt = utcDayStart(now);
  const utcDay = periodStartedAt.toISOString().slice(0, 10);
  const [subscriptionsResult, entitlementsResult, usageResult, trialResult, paymentResult, recurringResult] = await Promise.all([
    databasePool.query<{
      product: BillingPlan;
      status: "ACTIVE" | "TRIALING";
      currentPeriodEnd: Date | null;
    }>(
      `SELECT "product", "status", ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} AT TIME ZONE 'UTC' AS "currentPeriodEnd"
       FROM "BillingSubscription"
       WHERE "guildId" = $1
         AND "status" = ANY($2::"BillingSubscriptionStatus"[])
         AND ("currentPeriodEnd" IS NULL OR ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} > $3)
       ORDER BY "createdAt" DESC`,
      [guildId, ACTIVE_STATUSES, utcTimestamp(now)],
    ),
    databasePool.query<{
      feature: BillingFeature;
      validUntil: Date | null;
    }>(
      `SELECT entitlement."feature", entitlement."validUntil" AT TIME ZONE 'UTC' AS "validUntil"
       FROM "GuildEntitlement" entitlement
       LEFT JOIN "BillingSubscription" subscription ON subscription."id" = entitlement."subscriptionId"
       WHERE entitlement."guildId" = $1
         AND entitlement."active" = true
         AND (entitlement."validUntil" IS NULL OR ${paidAccessEndSql('entitlement."validUntil"', 'subscription.provider')} > $2)
         AND (
           entitlement."source" = 'MANUAL'
           OR (
             subscription."status" = ANY($3::"BillingSubscriptionStatus"[])
             AND (subscription."currentPeriodEnd" IS NULL OR ${paidAccessEndSql('subscription."currentPeriodEnd"', 'subscription.provider')} > $2)
           )
         )`,
      [guildId, utcTimestamp(now), ACTIVE_STATUSES],
    ),
    databasePool.query<{ metric: BillingUsageMetric; count: number }>(
      `SELECT "metric", "count"
       FROM "BillingUsageCounter"
       WHERE "guildId" = $1
         AND "periodStartedAt" >= $2::date
         AND "periodStartedAt" < ($2::date + INTERVAL '1 day')`,
      [guildId, utcDay],
    ),
    databasePool.query<{ used: boolean }>(
      `SELECT EXISTS(
        SELECT 1 FROM "BillingSubscription"
        WHERE "provider" = 'INTERNAL'
          AND "externalSubscriptionId" = $1
      ) AS "used"`,
      [`trial:${guildId}`],
    ),
    databasePool.query<{ pending: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM "BillingPaymentOrder"
         WHERE "guildId" = $1 AND (status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') OR "reviewState" = 'OPEN')
       ) AS pending`, [guildId],
    ),
    databasePool.query<{ id: number; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: Date | null }>(
      `SELECT id, status::text, "cancelAtPeriodEnd", "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd"
       FROM "BillingSubscription" WHERE "guildId" = $1 AND provider = 'ASAAS' AND product = 'BUNDLE'
         AND metadata->>'recurring' = 'true' AND status IN ('ACTIVE','EXPIRED','PAST_DUE')
         AND "cancelAtPeriodEnd" = false AND "externalSubscriptionId" NOT LIKE 'checkout:%'
         AND metadata->>'state' IS DISTINCT FROM 'AWAITING_FIRST_PAYMENT'
       ORDER BY "createdAt" DESC LIMIT 1`, [guildId],
    ),
  ]);

  const features = new Set<BillingFeature>();
  for (const subscription of subscriptionsResult.rows) {
    if (subscription.product !== "FREE") {
      for (const feature of FEATURES_BY_PRODUCT[subscription.product]) features.add(feature);
    }
  }
  for (const entitlement of entitlementsResult.rows) features.add(entitlement.feature);

  const usage: Record<BillingUsageMetric, number> = {
    EVENTS_STARTED: 0,
    MARKET_QUERY: 0,
    KILLBOARD_NOTIFICATION: 0,
  };
  for (const row of usageResult.rows) usage[row.metric] = Number(row.count);

  const subscriptions = subscriptionsResult.rows;
  const validUntil = subscriptions
    .map((subscription) => subscription.currentPeriodEnd)
    .filter((value): value is Date => value !== null)
    .sort((left, right) => right.getTime() - left.getTime())[0] ?? null;

  const state: DashboardBillingState = {
    plan: planFromProducts(subscriptions.map((subscription) => subscription.product)),
    isTrial: subscriptions.some((subscription) => subscription.status === "TRIALING"),
    validUntil: validUntil?.toISOString() ?? null,
    features: [...features],
    trialUsed: Boolean(trialResult.rows[0]?.used),
    paymentPending: Boolean(paymentResult.rows[0]?.pending),
    recurringSubscription: recurringResult.rows[0] ? {
      id: recurringResult.rows[0].id,
      status: recurringResult.rows[0].status,
      cancelAtPeriodEnd: recurringResult.rows[0].cancelAtPeriodEnd,
      currentPeriodEnd: recurringResult.rows[0].currentPeriodEnd?.toISOString() ?? null,
    } : null,
    usage,
  };

  return state;
}

export type TrialActivationResult =
  | { activated: true; state: DashboardBillingState }
  | { activated: false; reason: "already_used" | "paid_subscription" | "pending_payment"; state: DashboardBillingState };

export async function activateDashboardTrial(guildId: string, discordUserId: string): Promise<TrialActivationResult> {
  const now = new Date();
  const currentPeriodEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const externalSubscriptionId = `trial:${guildId}`;
  const client = await databasePool.connect();

  try {
    await client.query("BEGIN");
    await lockGuildBilling(client, guildId);

    const guild = await client.query<{ guildID: string }>('SELECT "guildID" FROM "Guilds" WHERE "guildID" = $1 FOR KEY SHARE', [guildId]);
    if (!guild.rowCount) throw new Error("Guild is not configured.");

    const existingTrial = await client.query<{ id: number }>(
      `SELECT "id" FROM "BillingSubscription"
       WHERE "provider" = 'INTERNAL' AND "externalSubscriptionId" = $1`,
      [externalSubscriptionId],
    );
    if (existingTrial.rowCount) {
      await client.query("COMMIT");
      return { activated: false, reason: "already_used", state: await getDashboardBillingState(guildId) };
    }

    const openPayment = await client.query(`SELECT 1 FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND (status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') OR "reviewState" = 'OPEN') LIMIT 1`, [guildId]);
    if (openPayment.rowCount) {
      await client.query("COMMIT");
      return { activated: false, reason: "pending_payment", state: await getDashboardBillingState(guildId) };
    }
    if (await hasActivePremium(client, guildId)) {
      await client.query("COMMIT");
      return { activated: false, reason: "paid_subscription", state: await getDashboardBillingState(guildId) };
    }

    const paidSubscription = await client.query<{ id: number }>(
      `SELECT "id" FROM "BillingSubscription"
       WHERE "guildId" = $1
         AND (
           ("provider" = ANY($2::"BillingProvider"[])
             AND "status" = 'ACTIVE'
             AND ("currentPeriodEnd" IS NULL OR ${paidAccessEndSql('"currentPeriodEnd"', 'provider')} > $3))
           OR ("provider" = ANY($2::"BillingProvider"[])
             AND metadata->>'recurring' = 'true'
             AND ("provider" = 'STRIPE' OR "externalSubscriptionId" NOT LIKE 'checkout:%')
             AND "status" IN ('ACTIVE','PAST_DUE','EXPIRED')
             AND COALESCE(metadata->'cancellation'->>'status','') <> 'CONFIRMED')
         )
       LIMIT 1`,
      [guildId, ["STRIPE", "ASAAS"], utcTimestamp(now)],
    );
    if (paidSubscription.rowCount) {
      await client.query("COMMIT");
      return { activated: false, reason: "paid_subscription", state: await getDashboardBillingState(guildId) };
    }

    let subscriptionId: number;
    try {
      const created = await client.query<{ id: number }>(
        `INSERT INTO "BillingSubscription" (
          "guildId", "product", "provider", "status", "externalSubscriptionId",
          "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", "metadata", "updatedAt"
        ) VALUES ($1, 'BUNDLE', 'INTERNAL', 'TRIALING', $2, $3, $4, $5, $6::jsonb, $3)
        RETURNING "id"`,
        [guildId, externalSubscriptionId, utcTimestamp(now), utcTimestamp(currentPeriodEnd), discordUserId, JSON.stringify({ trial: true, durationDays: 7 })],
      );
      subscriptionId = created.rows[0].id;
    } catch (error: unknown) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        await client.query("ROLLBACK");
        return { activated: false, reason: "already_used", state: await getDashboardBillingState(guildId) };
      }
      throw error;
    }

    for (const feature of FEATURES_BY_PRODUCT.BUNDLE) {
      await client.query(
        `INSERT INTO "GuildEntitlement" (
          "guildId", "feature", "source", "subscriptionId", "active", "validUntil", "updatedAt"
        ) VALUES ($1, $2::"BillingFeature", 'TRIAL', $3, true, $4, $5)
        ON CONFLICT ("guildId", "feature") DO UPDATE SET
          "source" = 'TRIAL',
          "subscriptionId" = EXCLUDED."subscriptionId",
          "active" = true,
          "validUntil" = EXCLUDED."validUntil",
          "updatedAt" = EXCLUDED."updatedAt"`,
        [guildId, feature, subscriptionId, utcTimestamp(currentPeriodEnd), utcTimestamp(now)],
      );
    }

    await client.query("COMMIT");
    return { activated: true, state: await getDashboardBillingState(guildId) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
