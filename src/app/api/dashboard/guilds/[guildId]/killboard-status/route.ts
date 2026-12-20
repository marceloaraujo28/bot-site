import { NextRequest, NextResponse } from "next/server";
import {
  DashboardAuthenticationError,
  DashboardReauthenticationError,
  DiscordGuildFetchError,
  getLiveAuthorizedConfiguredGuild,
} from "@/lib/dashboard-guilds";
import { getCachedKillboardStatus } from "@/lib/killboard-status-cache";

export const runtime = "nodejs";

export async function GET(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    const { guildId } = await params;
    const authorizedGuild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorizedGuild) return NextResponse.json({ error: "guild_not_authorized" }, { status: 403 });

    const status = await getCachedKillboardStatus();
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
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
