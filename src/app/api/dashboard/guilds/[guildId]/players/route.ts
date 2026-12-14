import { NextRequest, NextResponse } from "next/server";
import {
  DashboardAuthenticationError,
  DashboardReauthenticationError,
  DiscordGuildFetchError,
  getLiveAuthorizedConfiguredGuild,
} from "@/lib/dashboard-guilds";
import { databasePool } from "@/lib/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PlayerRow = {
  userId: string;
  discordDisplayName: string | null;
  eventsParticipated: string;
  totalTimeMs: string;
  averageTimeMs: string;
  currentBalance: string;
  totalEarned: string;
  lastEventAt: Date | null;
};

const noStore = { "Cache-Control": "no-store" };

function boundedInteger(value: string | null, fallback: number, maximum: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    const { guildId } = await params;
    const authorizedGuild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorizedGuild) return NextResponse.json({ error: "guild_not_authorized" }, { status: 403, headers: noStore });

    const searchParams = request.nextUrl.searchParams;
    const requestedPeriod = searchParams.get("period");
    const period = requestedPeriod === "3m" || requestedPeriod === "all" ? requestedPeriod : "30d";
    const pageSize = boundedInteger(searchParams.get("pageSize"), 25, 50);
    const requestedPage = boundedInteger(searchParams.get("page"), 1, 1_000_000);
    const periodPredicate = period === "30d"
      ? `AND e."eventAt" >= NOW() - INTERVAL '30 days'`
      : period === "3m"
        ? `AND e."eventAt" >= NOW() - INTERVAL '3 months'`
        : "";

    // Only finished/closed events count, and participant rows need evidence of
    // actual participation so pending signups are not included as players.
    const playerCte = `WITH terminal_events AS (
        SELECT e.id, e."guildId",
          COALESCE(
            CASE WHEN e."endTime" > 0 THEN to_timestamp(e."endTime"::double precision / 1000) END,
            CASE WHEN e."startTime" > 0 THEN to_timestamp(e."startTime"::double precision / 1000) END,
            e."createdAt" AT TIME ZONE 'UTC'
          ) AS "eventAt"
        FROM "Event" e
        WHERE e."guildId" = $1 AND e.status IN ('finished','closed')
      ), qualifying_participation AS (
        SELECT p."userId", p."guildID", p."eventId", COALESCE(p."totalTime",0)::numeric AS "durationMs", e."eventAt"
        FROM "Participant" p
        JOIN terminal_events e ON e.id = p."eventId" AND e."guildId" = p."guildID"
        WHERE p."guildID" = $1
          AND (COALESCE(p."totalTime",0) > 0 OR p."joinTime" IS NOT NULL OR p.percentage > 0)
          ${periodPredicate}
      ), player_summary AS (
        SELECT u."userId", u."discordDisplayName",
          COUNT(DISTINCT p."eventId")::text AS "eventsParticipated",
          COALESCE(SUM(p."durationMs"),0)::text AS "totalTimeMs",
          FLOOR(COALESCE(SUM(p."durationMs"),0) / COUNT(DISTINCT p."eventId"))::text AS "averageTimeMs",
          u."currentBalance"::text AS "currentBalance",
          u."totalEarned"::text AS "totalEarned",
          MAX(p."eventAt") AS "lastEventAt"
        FROM qualifying_participation p
        JOIN "User" u ON u."userId" = p."userId" AND u."guildID" = p."guildID"
        GROUP BY u."userId", u."discordDisplayName", u."currentBalance", u."totalEarned"
      )`;

    const countResult = await databasePool.query<{ totalRows: string }>(
      `${playerCte} SELECT COUNT(*)::text AS "totalRows" FROM player_summary`, [guildId],
    );
    const totalRows = BigInt(countResult.rows[0]?.totalRows ?? "0");
    const totalPages = Math.max(1, Number((totalRows + BigInt(pageSize) - BigInt(1)) / BigInt(pageSize)));
    const page = Math.min(requestedPage, totalPages);
    const offset = BigInt(page - 1) * BigInt(pageSize);
    const result = await databasePool.query<PlayerRow>(
      `${playerCte}
       SELECT "userId", "discordDisplayName", "eventsParticipated", "totalTimeMs", "averageTimeMs", "currentBalance", "totalEarned", "lastEventAt"
       FROM player_summary
       ORDER BY "totalTimeMs"::numeric DESC, "userId" ASC
       LIMIT $2::int OFFSET $3::bigint`,
      [guildId, pageSize, offset.toString()],
    );

    return NextResponse.json({
      players: result.rows.map((player) => ({ ...player, lastEventAt: player.lastEventAt?.toISOString() ?? null })),
      page,
      pageSize,
      period,
      totalRows: totalRows.toString(),
      totalPages,
    }, { headers: noStore });
  } catch (error) {
    if (error instanceof DashboardAuthenticationError || error instanceof DashboardReauthenticationError) {
      return NextResponse.json({ error: "reauthentication_required" }, { status: 401, headers: noStore });
    }
    if (error instanceof DiscordGuildFetchError) {
      return NextResponse.json(
        { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
        { status: error.rateLimited ? 503 : 502, headers: { ...noStore, ...(error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : {}) } },
      );
    }
    console.error("Dashboard player lookup failed.");
    return NextResponse.json({ error: "players_unavailable" }, { status: 503, headers: noStore });
  }
}
