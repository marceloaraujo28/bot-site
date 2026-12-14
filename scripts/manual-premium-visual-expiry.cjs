#!/usr/bin/env node
// Local-only, reviewed manual BUNDLE grant for a five-minute visual-expiry test.
// Defaults to a read-only dry run. Requires explicit --apply and guild confirmation.
const { Pool } = require("pg");
const { execFileSync } = require("node:child_process");

const GUILD_ID = "1571956468260016259";
const TEST_KEY = `visual-expiry-5m:${GUILD_ID}:v1`;
const REASON = "TEST_VISUAL_EXPIRY_5_MIN";
const FEATURES = ["EVENTS", "MARKET", "KILLBOARD"];
const apply = process.argv.includes("--apply");
const confirmGuild = process.argv.find((arg) => arg.startsWith("--confirm-guild="))?.split("=")[1];

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function inspectLocalContainer(port) {
  if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) throw new Error("Recusado: sobrescrita de contexto Docker.");
  try {
    const runDocker = (...args) => JSON.parse(execFileSync("docker", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }));
    const contexts = runDocker("context", "inspect");
    if (contexts.length !== 1 || contexts[0].Endpoints?.docker?.Host !== "npipe:////./pipe/dockerDesktopLinuxEngine") throw new Error();
    const containers = runDocker("inspect", "postgres_db");
    if (containers.length !== 1) throw new Error();
    const container = containers[0];
    const bindings = container.NetworkSettings?.Ports?.["5432/tcp"] || [];
    if (container.Name !== "/postgres_db" || !container.State?.Running || !bindings.some((binding) => binding.HostPort === port && ["127.0.0.1", "0.0.0.0", "::", "::1"].includes(binding.HostIp))) throw new Error();
    const addresses = Object.values(container.NetworkSettings.Networks || {}).map((network) => network.IPAddress).filter(Boolean);
    if (!addresses.length) throw new Error();
    return addresses;
  } catch {
    throw new Error("Recusado: não foi possível confirmar o contêiner PostgreSQL local e sua porta.");
  }
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  const actor = process.env.MANUAL_GRANT_ACTOR_DISCORD_ID;
  if (!connectionString) throw new Error("DATABASE_URL não configurada.");
  if (!actor || !/^\d{17,20}$/.test(actor)) throw new Error("Defina MANUAL_GRANT_ACTOR_DISCORD_ID com o ID Discord do operador.");
  const parsed = new URL(connectionString);
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") throw new Error("URL PostgreSQL inválida.");
  if (!(["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) || parsed.pathname !== "/botdiscord" || [...parsed.searchParams].some(([key, value]) => key !== "schema" || value !== "public") || parsed.searchParams.getAll("schema").length > 1) {
    throw new Error("Recusado: este script só aceita PostgreSQL local na database botdiscord.");
  }
  const containerAddresses = inspectLocalContainer(parsed.port || "5432");
  parsed.searchParams.delete("schema");
  if (apply && confirmGuild !== GUILD_ID) throw new Error(`Para aplicar, use --apply --confirm-guild=${GUILD_ID}.`);
  if (!apply && confirmGuild) throw new Error("A confirmação de guild só é válida junto de --apply.");

  const pool = new Pool({ connectionString: parsed.toString(), options: "-c search_path=public", max: 1, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();
  try {
    const identity = await client.query("SELECT current_database() AS database, inet_server_addr()::text AS address, current_schema() AS schema");
    if (identity.rows[0].database !== "botdiscord" || identity.rows[0].schema !== "public" || !containerAddresses.includes(identity.rows[0].address?.split("/")[0])) {
      throw new Error("Recusado: o servidor PostgreSQL não confirmou banco e endereço locais esperados.");
    }
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`billing:${GUILD_ID}`]);
    const guild = await client.query('SELECT "guildID" FROM "Guilds" WHERE "guildID" = $1 FOR UPDATE', [GUILD_ID]);
    if (!guild.rowCount) throw new Error("Guild de teste não existe neste banco.");

    // Idempotency: a rerun reports the already-created test grant and never inserts a duplicate.
    const prior = await client.query(
      `SELECT id, status::text AS status, "currentPeriodStart" AT TIME ZONE 'UTC' AS "currentPeriodStart",
              "currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd"
       FROM "BillingSubscription" WHERE provider = 'INTERNAL' AND "externalSubscriptionId" = $1 FOR UPDATE`,
      [TEST_KEY],
    );
    if (prior.rowCount) {
      await client.query("ROLLBACK");
      const row = prior.rows[0];
      console.log(JSON.stringify({ mode: "already_exists_no_change", guildId: GUILD_ID, subscriptionId: row.id, status: row.status, currentPeriodStart: row.currentPeriodStart, currentPeriodEnd: row.currentPeriodEnd }, null, 2));
      return;
    }

    const pending = await client.query(
      `SELECT id FROM "BillingPaymentOrder" WHERE "guildId" = $1 AND (status IN ('CREATING','PENDING','UNCERTAIN','REVIEW') OR "reviewState" = 'OPEN') LIMIT 1`,
      [GUILD_ID],
    );
    if (pending.rowCount) throw new Error("Há pagamento pendente/em revisão; nenhum dado foi alterado.");

    // Refuse all active subscriptions, including trials and simulated providers.
    const activeSubscription = await client.query(
      `SELECT id FROM "BillingSubscription" WHERE "guildId" = $1 AND status IN ('ACTIVE','TRIALING')
       AND ("currentPeriodEnd" IS NULL OR "currentPeriodEnd" > (NOW() AT TIME ZONE 'UTC')) LIMIT 1`,
      [GUILD_ID],
    );
    if (activeSubscription.rowCount) throw new Error("Há assinatura ou teste ativo; nenhum dado foi alterado.");

    const beforeSubscriptions = await client.query(
      `SELECT s.*, s."currentPeriodStart" AT TIME ZONE 'UTC' AS "currentPeriodStart", s."currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd",
              s."createdAt" AT TIME ZONE 'UTC' AS "createdAt", s."updatedAt" AT TIME ZONE 'UTC' AS "updatedAt"
       FROM "BillingSubscription" s WHERE s."guildId" = $1 AND s.provider = 'INTERNAL' AND s.metadata->>'manual' = 'true' ORDER BY s."createdAt" DESC`,
      [GUILD_ID],
    );
    const beforeEntitlements = await client.query(
      `SELECT feature::text AS feature, source::text AS source, "subscriptionId", active,
              "validUntil" AT TIME ZONE 'UTC' AS "validUntil"
       FROM "GuildEntitlement" WHERE "guildId" = $1 AND feature = ANY($2::"BillingFeature"[]) FOR UPDATE`,
      [GUILD_ID, FEATURES],
    );
    // Expiry checks only the timestamps; they do not restore overrideSnapshot.
    // Never overwrite even an inactive historical entitlement in this test.
    if (beforeEntitlements.rowCount) throw new Error("Há direitos existentes; nenhum dado foi alterado.");
    const before = { subscriptions: beforeSubscriptions.rows, entitlements: beforeEntitlements.rows };
    const now = new Date();
    const validUntil = new Date(now.getTime() + 5 * 60 * 1000);
    const utc = (date) => date.toISOString().replace(/Z$/, "");
    const overrideSnapshot = beforeEntitlements.rows;

    if (apply) {
      const inserted = await client.query(
        `INSERT INTO "BillingSubscription" ("guildId", product, provider, status, "externalSubscriptionId", "currentPeriodStart", "currentPeriodEnd", "createdByDiscordUserId", metadata, "updatedAt")
         VALUES ($1, 'BUNDLE', 'INTERNAL', 'ACTIVE', $2, $3, $4, $5, $6::jsonb, $3) RETURNING id`,
        [GUILD_ID, TEST_KEY, utc(now), utc(validUntil), actor, JSON.stringify({ manual: true, action: "grant", reason: REASON, visualExpiryTest: true, durationSeconds: 300, overrideSnapshot })],
      );
      const subscriptionId = inserted.rows[0].id;
      for (const feature of FEATURES) {
        await client.query(
          `INSERT INTO "GuildEntitlement" ("guildId", feature, source, "subscriptionId", active, "validUntil", "updatedAt")
           VALUES ($1, $2::"BillingFeature", 'MANUAL', $3, true, $4, $5)
           ON CONFLICT ("guildId", feature) DO UPDATE SET source = 'MANUAL', "subscriptionId" = EXCLUDED."subscriptionId", active = true, "validUntil" = EXCLUDED."validUntil", "updatedAt" = EXCLUDED."updatedAt"`,
          [GUILD_ID, feature, subscriptionId, utc(validUntil), utc(now)],
        );
      }
      const afterSubscriptions = await client.query(
        `SELECT s.*, s."currentPeriodStart" AT TIME ZONE 'UTC' AS "currentPeriodStart", s."currentPeriodEnd" AT TIME ZONE 'UTC' AS "currentPeriodEnd",
                s."createdAt" AT TIME ZONE 'UTC' AS "createdAt", s."updatedAt" AT TIME ZONE 'UTC' AS "updatedAt"
         FROM "BillingSubscription" s WHERE s."guildId" = $1 AND s.provider = 'INTERNAL' AND s.metadata->>'manual' = 'true' ORDER BY s."createdAt" DESC`,
        [GUILD_ID],
      );
      const afterEntitlements = await client.query(
        `SELECT feature::text AS feature, source::text AS source, "subscriptionId", active,
                "validUntil" AT TIME ZONE 'UTC' AS "validUntil"
         FROM "GuildEntitlement" WHERE "guildId" = $1 AND feature = ANY($2::"BillingFeature"[]) ORDER BY feature`,
        [GUILD_ID, FEATURES],
      );
      const after = { subscriptions: afterSubscriptions.rows, entitlements: afterEntitlements.rows };
      await client.query(
        `INSERT INTO "AdminAuditLog" ("actorDiscordUserId", "targetGuildId", action, reason, "beforeState", "afterState", metadata)
         VALUES ($1, $2, 'manual_plan_grant', $3, $4::jsonb, $5::jsonb, $6::jsonb)`,
        [actor, GUILD_ID, REASON, JSON.stringify(before), JSON.stringify(after), JSON.stringify({ product: "BUNDLE", durationSeconds: 300, testKey: TEST_KEY })],
      );
      await client.query("COMMIT");
      console.log(JSON.stringify({ mode: "applied", guildId: GUILD_ID, subscriptionId, validUntil: validUntil.toISOString(), features: FEATURES }, null, 2));
    } else {
      await client.query("ROLLBACK");
      console.log(JSON.stringify({ mode: "dry_run_no_change", guildId: GUILD_ID, wouldGrant: "BUNDLE", features: FEATURES, validFrom: now.toISOString(), validUntil: validUntil.toISOString(), reason: REASON, beforeSnapshot: before }, null, 2));
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => fail(error instanceof Error ? error.message : "Falha no script."));
