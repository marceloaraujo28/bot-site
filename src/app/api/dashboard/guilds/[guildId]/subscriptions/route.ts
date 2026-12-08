import { NextRequest, NextResponse } from "next/server";
import { hasSameOrigin } from "@/lib/admin-route";
import { cancelRecurringAsaasSubscription } from "@/lib/asaas";
import { DashboardAuthenticationError, DashboardReauthenticationError, DiscordGuildFetchError, getLiveAuthorizedConfiguredGuild } from "@/lib/dashboard-guilds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    if (!hasSameOrigin(request)) return NextResponse.json({ error: "invalid_origin" }, { status: 403 });
    const { guildId } = await params;
    const guild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!guild) return NextResponse.json({ error: "guild_not_authorized" }, { status: 403 });
    const body = await request.json().catch(() => null);
    if (body?.confirm !== true) return NextResponse.json({ error: "confirmation_required" }, { status: 400 });
    const result = await cancelRecurringAsaasSubscription(guildId, guild.discordUserId);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DashboardAuthenticationError || error instanceof DashboardReauthenticationError) return NextResponse.json({ error: "reauthentication_required" }, { status: 401 });
    if (error instanceof DiscordGuildFetchError) return NextResponse.json(
      { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
      { status: error.rateLimited ? 503 : 502, headers: error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
    );
    if (error instanceof Error && ["recurring_subscription_not_found", "subscription_environment_mismatch"].includes(error.message)) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error("Recurring subscription cancellation failed.");
    return NextResponse.json({ error: "subscription_unavailable" }, { status: 503 });
  }
}
