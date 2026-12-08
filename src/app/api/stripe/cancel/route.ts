import { NextRequest, NextResponse } from "next/server";
import { hasSameOrigin } from "@/lib/admin-route";
import { DashboardAuthenticationError, DashboardReauthenticationError, DiscordGuildFetchError, getLiveAuthorizedConfiguredGuild } from "@/lib/dashboard-guilds";
import { cancelStripeSubscription } from "@/lib/stripe-billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!hasSameOrigin(request)) return NextResponse.json({ error: "invalid_origin" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const guildId = body && typeof body === "object" && !Array.isArray(body) && typeof body.guildId === "string" ? body.guildId : "";
  if (!/^\d{5,25}$/.test(guildId)) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  try {
    const authorized = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorized) return NextResponse.json({ error: "guild_forbidden" }, { status: 403 });
    return NextResponse.json(await cancelStripeSubscription(guildId, authorized.discordUserId));
  } catch (error) {
    if (error instanceof DashboardAuthenticationError) return NextResponse.json({ error: "authentication_required" }, { status: 401 });
    if (error instanceof DashboardReauthenticationError) return NextResponse.json({ error: "reauthentication_required" }, { status: 401 });
    if (error instanceof DiscordGuildFetchError) return NextResponse.json(
      { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
      { status: error.rateLimited ? 503 : 502, headers: error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
    );
    if (error instanceof Error && error.message === "subscription_not_found") return NextResponse.json({ error: "subscription_not_found" }, { status: 404 });
    console.error("Stripe cancellation could not be confirmed.");
    return NextResponse.json({ error: "cancellation_unavailable" }, { status: 503 });
  }
}
