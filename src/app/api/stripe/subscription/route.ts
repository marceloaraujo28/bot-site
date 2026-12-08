import { NextRequest, NextResponse } from "next/server";
import { DashboardAuthenticationError, DashboardReauthenticationError, DiscordGuildFetchError, getLiveAuthorizedConfiguredGuild } from "@/lib/dashboard-guilds";
import { getStripeSubscriptionStatus } from "@/lib/stripe-billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guildId = request.nextUrl.searchParams.get("guildId") ?? "";
  if (!/^\d{5,25}$/.test(guildId)) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  try {
    const authorized = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorized) return NextResponse.json({ error: "guild_forbidden" }, { status: 403 });
    return NextResponse.json(await getStripeSubscriptionStatus(guildId));
  } catch (error) {
    if (error instanceof DashboardAuthenticationError) return NextResponse.json({ error: "authentication_required" }, { status: 401 });
    if (error instanceof DashboardReauthenticationError) return NextResponse.json({ error: "reauthentication_required" }, { status: 401 });
    if (error instanceof DiscordGuildFetchError) return NextResponse.json(
      { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
      { status: error.rateLimited ? 503 : 502, headers: error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
    );
    console.error("Stripe subscription status could not be loaded.");
    return NextResponse.json({ error: "subscription_status_unavailable" }, { status: 503 });
  }
}
