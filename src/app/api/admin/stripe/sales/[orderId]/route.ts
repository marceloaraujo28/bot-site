import { AdminAuthenticationError, AdminAuthorizationError, requireBotOwner } from "@/lib/admin-auth";
import { resolveAdminStripeReview } from "@/lib/admin-stripe-review";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const { discordUserId } = await requireBotOwner();
    if (!isSameOrigin(request)) return NextResponse.json({ error: "same_origin_required" }, { status: 403, headers: noStore });
    const { orderId } = await params;
    if (!/^[a-f0-9-]{36}$/i.test(orderId)) return NextResponse.json({ error: "invalid_order" }, { status: 400, headers: noStore });
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return NextResponse.json({ error: "invalid_action_input" }, { status: 400, headers: noStore });
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid_action_input" }, { status: 400, headers: noStore }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "invalid_action_input" }, { status: 400, headers: noStore });
    const payload = body as Record<string, unknown>;
    if (payload.action !== "resolve" || payload.confirmed !== true || typeof payload.note !== "string") return NextResponse.json({ error: "invalid_action_input" }, { status: 400, headers: noStore });
    const result = await resolveAdminStripeReview(orderId, payload.note, discordUserId);
    return NextResponse.json({ result }, { headers: noStore });
  } catch (error) {
    if (error instanceof AdminAuthenticationError) return NextResponse.json({ error: "authentication_required" }, { status: 401, headers: noStore });
    if (error instanceof AdminAuthorizationError) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
    const code = error instanceof Error ? error.message : "";
    if (code === "order_not_found") return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
    if (["invalid_resolution_note", "invalid_action_input"].includes(code)) return NextResponse.json({ error: "invalid_action_input" }, { status: 400, headers: noStore });
    if (["review_not_open", "refund_in_progress"].includes(code)) return NextResponse.json({ error: code }, { status: 409, headers: noStore });
    console.error("Admin Stripe review action failed.");
    return NextResponse.json({ error: "sales_action_unavailable" }, { status: 503, headers: noStore });
  }
}
