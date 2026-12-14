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

type ParticipantRow = {
  userId: string;
  percentage: number;
  totalTime: string;
  joinTime: string | null;
  valueEvent: number;
};

type EventRow = {
  id: number;
  eventName: string;
  status: string;
  createdAt: Date;
  startTime: string | null;
  endTime: string | null;
  totalValue: string | null;
  guildFeeValue: string | null;
  sellerFeeValue: string | null;
  participants: ParticipantRow[];
};

export async function GET(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    const { guildId } = await params;
    const searchParams = request.nextUrl.searchParams;
    const period = searchParams.get("period") === "7d" || searchParams.get("period") === "30d" ? searchParams.get("period")! : "all";
    const requestedPage = Number.parseInt(searchParams.get("page") ?? "1", 10);
    const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const periodClause = period === "7d" ? `AND "createdAt" >= NOW() - INTERVAL '7 days'` : period === "30d" ? `AND "createdAt" >= NOW() - INTERVAL '30 days'` : "";
    const authorizedGuild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorizedGuild) {
      return NextResponse.json({ error: "guild_not_authorized" }, { status: 403 });
    }

    const summaryResult = await databasePool.query<{ total: string; gross: string | null }>(
      `SELECT COUNT(*)::text AS total,
              COALESCE(SUM(CASE WHEN status = 'closed' AND "guildFeeValue" IS NOT NULL AND "sellerFeeValue" IS NOT NULL THEN "totalValue" ELSE 0 END), 0)::text AS gross
       FROM "Event" WHERE "guildId" = $1 ${periodClause}`,
      [guildId],
    );
    const total = Number(summaryResult.rows[0]?.total ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / 10));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * 10;
    const result = await databasePool.query<EventRow>(
      `WITH recent_events AS (
        SELECT
          id,
          "eventName",
          status,
          "createdAt",
          "startTime"::text AS "startTime",
          "endTime"::text AS "endTime",
          "totalValue"::text AS "totalValue",
          "guildFeeValue"::text AS "guildFeeValue",
          "sellerFeeValue"::text AS "sellerFeeValue"
        FROM "Event"
        WHERE "guildId" = $1 ${periodClause}
        ORDER BY "createdAt" DESC, id DESC
        LIMIT 10 OFFSET $2
      )
      SELECT
        e.id,
        e."eventName",
        e.status,
        e."createdAt",
        e."startTime",
        e."endTime",
        e."totalValue",
        e."guildFeeValue",
        e."sellerFeeValue",
        COALESCE(
          json_agg(
            json_build_object(
              'userId', p."userId",
              'percentage', p.percentage,
              'totalTime', COALESCE(p."totalTime", 0)::text,
              'joinTime', p."joinTime"::text,
              'valueEvent', p."valueEvent"
            ) ORDER BY p.id
          ) FILTER (WHERE p.id IS NOT NULL),
          '[]'::json
        ) AS participants
      FROM recent_events e
      LEFT JOIN "Participant" p ON p."eventId" = e.id
      GROUP BY e.id, e."eventName", e.status, e."createdAt", e."startTime", e."endTime",
        e."totalValue", e."guildFeeValue", e."sellerFeeValue"
      ORDER BY e."createdAt" DESC, e.id DESC`,
      [guildId, offset],
    );

    const now = Date.now();
    const events = result.rows.map((event) => ({
      ...event,
      durationMs:
        event.startTime === null
          ? null
          : Math.max(0, Number(event.endTime ?? (event.status === "started" ? now : NaN)) - Number(event.startTime)) || null,
      participants: event.participants.map((participant) => ({
        ...participant,
        // Include the currently open interval in the displayed accumulated time.
        totalTime:
          Number(participant.totalTime) +
          (event.status === "started" && participant.joinTime !== null
            ? Math.max(0, now - Number(participant.joinTime))
            : 0),
        status:
          event.status === "started"
            ? participant.joinTime !== null
              ? "participating"
              : "left"
            : event.status === "pending"
              ? "waiting"
              : "completed",
      })),
    }));

    return NextResponse.json({ events, page: safePage, pageSize: 10, total, totalPages, summary: { eventCount: total, grossValue: summaryResult.rows[0]?.gross ?? "0" }, period }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DashboardAuthenticationError || error instanceof DashboardReauthenticationError) {
      return NextResponse.json({ error: "reauthentication_required" }, { status: 401 });
    }
    if (error instanceof DiscordGuildFetchError) {
      return NextResponse.json(
        { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
        { status: error.rateLimited ? 503 : 502, headers: error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
      );
    }
    console.error("Dashboard event history lookup failed.");
    return NextResponse.json({ error: "events_unavailable" }, { status: 503 });
  }
}
