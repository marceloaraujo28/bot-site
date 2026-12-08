import { NextRequest, NextResponse } from "next/server";
import { hasSameOrigin } from "@/lib/admin-route";
import { createCardCheckoutOrder, createPixOrder, getActivePixOrder, getPixOrder, publicOrder } from "@/lib/asaas";
import { DashboardAuthenticationError, DashboardReauthenticationError, DiscordGuildFetchError, getLiveAuthorizedConfiguredGuild } from "@/lib/dashboard-guilds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown) {
  if (error instanceof DashboardAuthenticationError || error instanceof DashboardReauthenticationError) return NextResponse.json({ error: "reauthentication_required" }, { status: 401 });
  if (error instanceof DiscordGuildFetchError) return NextResponse.json(
    { error: error.rateLimited ? "discord_rate_limited" : "discord_unavailable" },
    { status: error.rateLimited ? 503 : 502, headers: error.rateLimited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
  );
  if (error instanceof Error && ["invalid_duration", "order_in_progress", "active_premium"].includes(error.message)) return NextResponse.json({ error: error.message }, { status: 409 });
  console.error("Payment request failed.");
  return NextResponse.json({ error: "payment_unavailable" }, { status: 503 });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    if (!hasSameOrigin(request)) return NextResponse.json({ error: "invalid_origin" }, { status: 403 });
    const { guildId } = await params;
    const guild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!guild) return NextResponse.json({ error: "guild_not_authorized" }, { status: 403 });
    const body = await request.json().catch(() => null);
    if (!body || typeof body.months !== "number") return NextResponse.json({ error: "invalid_duration" }, { status: 400 });
    const method = body.paymentMethod === undefined ? "PIX" : body.paymentMethod;
    if (method !== "PIX" && method !== "CREDIT_CARD") return NextResponse.json({ error: "invalid_payment_method" }, { status: 400 });
    const order = method === "CREDIT_CARD"
      ? await createCardCheckoutOrder(guildId, guild.discordUserId, body.months)
      : await createPixOrder(guildId, guild.discordUserId, body.months);
    return NextResponse.json(publicOrder(order), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return failure(error); }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ guildId: string }> }) {
  try {
    const { guildId } = await params;
    const guild = await getLiveAuthorizedConfiguredGuild(request, guildId);
    if (!guild) return NextResponse.json({ error: "guild_not_authorized" }, { status: 403 });
    const orderId = request.nextUrl.searchParams.get("id");
    if (!orderId) {
      const active = await getActivePixOrder(guildId);
      return NextResponse.json(active ? publicOrder(active) : null, { headers: { "Cache-Control": "no-store" } });
    }
    if (!/^[a-f0-9-]{36}$/i.test(orderId)) return NextResponse.json({ error: "invalid_order" }, { status: 400 });
    const order = await getPixOrder(guildId, orderId);
    if (!order) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(publicOrder(order), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return failure(error); }
}
