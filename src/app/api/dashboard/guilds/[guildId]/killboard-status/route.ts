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

const REGIONS = ["americas", "europe", "asia"] as const;

type CollectorStatusRow = {
  region: (typeof REGIONS)[number];
  lastSuccessAt: Date | null;
  latestEventOccurredAt: Date | null;
  unavailableSince: Date | null;
};

export async function GET(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    const { guildId } = await params;
    const authorizedGuild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorizedGuild) return NextResponse.json({ error: "guild_not_authorized" }, { status: 403 });

    const result = await databasePool.query<CollectorStatusRow>(
      `SELECT region, "lastSuccessAt", "latestEventOccurredAt", "unavailableSince"
       FROM "KillboardCollectorState"
       WHERE region = ANY($1::text[])`,
      [REGIONS],
    );
    const rowsByRegion = new Map(result.rows.map((row) => [row.region, row]));
    const regions = REGIONS.map((region) => {
      const row = rowsByRegion.get(region);
      return {
        region,
        lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
        latestEventOccurredAt: row?.latestEventOccurredAt?.toISOString() ?? null,
        unavailableSince: row?.unavailableSince?.toISOString() ?? null,
      };
    });

    return NextResponse.json({ regions }, { headers: { "Cache-Control": "no-store" } });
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
    console.error("Dashboard Killboard status lookup failed.");
    return NextResponse.json({ error: "killboard_status_unavailable" }, { status: 503 });
  }
}
