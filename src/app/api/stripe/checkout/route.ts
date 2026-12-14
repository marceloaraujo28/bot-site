import { NextRequest, NextResponse } from "next/server";
import { hasSameOrigin } from "@/lib/admin-route";
import { DashboardAuthenticationError, DashboardReauthenticationError, DiscordGuildFetchError, getLiveAuthorizedConfiguredGuild } from "@/lib/dashboard-guilds";
import { createStripeCheckout } from "@/lib/stripe-billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOCALES = new Set(["en-US", "pt-BR", "es-ES", "pl", "ru", "tr"]);

export async function POST(request: NextRequest) {
  if (!hasSameOrigin(request)) return NextResponse.json({ error: "invalid_origin" }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  const guildId = typeof body.guildId === "string" ? body.guildId : "";
  const periodMonths = body.periodMonths;
  const locale = typeof body.locale === "string" && LOCALES.has(body.locale) ? body.locale : "en-US";
  if (!/^\d{5,25}$/.test(guildId) || ![1, 6, 12].includes(periodMonths)) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  try {
    const authorized = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!authorized) return NextResponse.json({ error: "guild_forbidden" }, { status: 403 });
    const result = await createStripeCheckout(guildId, authorized.discordUserId, periodMonths as number, locale);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof DashboardAuthenticationError) return NextResponse.json({ error: "authentication_required" }, { status: 401 });
    if (error instanceof DashboardReauthenticationError) return NextResponse.json({ error: "reauthentication_required" }, { status: 401 });
    if (error instanceof DiscordGuildFetchError) return NextResponse.json(
      { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
      { status: error.rateLimited ? 503 : 502, headers: error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
    );
    const code = error instanceof Error ? error.message : "";
    const known = new Set(["invalid_duration", "guild_not_configured", "active_premium", "order_in_progress", "subscription_in_progress"]);
    if (known.has(code)) return NextResponse.json({ error: code }, { status: code === "invalid_duration" ? 400 : code === "guild_not_configured" ? 404 : 409 });
    console.error("Stripe checkout could not be created.");
    return NextResponse.json({ error: "checkout_unavailable" }, { status: 503 });
  }
}
