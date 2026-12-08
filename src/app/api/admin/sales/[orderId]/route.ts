import { AdminAuthenticationError, AdminAuthorizationError, requireBotOwner } from "@/lib/admin-auth";
import { getAdminSaleDetail, performAdminSaleAction, type AdminSaleActionInput } from "@/lib/admin-backoffice";
import { assertAsaasRefundConfiguration, submitAdminAsaasRefund } from "@/lib/asaas";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

type AdminSaleRouteAction = AdminSaleActionInput;

async function parseAction(request: Request): Promise<AdminSaleRouteAction> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error("invalid_action_input");
  let parsed: unknown;
  try { parsed = await request.json(); } catch { throw new Error("invalid_action_input"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_action_input");
  const body = parsed as Record<string, unknown>;
  if (body.action === "approve" && typeof body.reason === "string") return { action: "approve", reason: body.reason };
  if (body.action === "resolve" && typeof body.note === "string") return { action: "resolve", note: body.note };
  if (body.action === "close_uncertain" && typeof body.reason === "string" && body.confirmed === true) return { action: "close_uncertain", reason: body.reason, confirmed: true };
  if (body.action === "refund" && typeof body.reason === "string" && typeof body.amountCents === "number" && typeof body.idempotencyKey === "string") {
    return { action: "refund", reason: body.reason, amountCents: body.amountCents, idempotencyKey: body.idempotencyKey };
  }
  throw new Error("invalid_action_input");
}

export async function GET(_request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    await requireBotOwner();
    const { orderId } = await params;
    if (!/^[a-f0-9-]{36}$/i.test(orderId)) return NextResponse.json({ error: "invalid_order" }, { status: 400, headers: noStore });
    const detail = await getAdminSaleDetail(orderId);
    if (!detail) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
    return NextResponse.json(detail, { headers: noStore });
  } catch (error) {
    if (error instanceof AdminAuthenticationError) return NextResponse.json({ error: "authentication_required" }, { status: 401, headers: noStore });
    if (error instanceof AdminAuthorizationError) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
    console.error("Admin sale detail lookup failed.");
    return NextResponse.json({ error: "sales_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const { discordUserId } = await requireBotOwner();
    if (!isSameOrigin(request)) return NextResponse.json({ error: "same_origin_required" }, { status: 403, headers: noStore });
    const { orderId } = await params;
    if (!/^[a-f0-9-]{36}$/i.test(orderId)) return NextResponse.json({ error: "invalid_order" }, { status: 400, headers: noStore });
    const input = await parseAction(request);
    if (input.action === "refund") assertAsaasRefundConfiguration();
    const result = await performAdminSaleAction(orderId, input, discordUserId);
    if (result.action === "refund" && result.submitProvider) {
      const providerResult = await submitAdminAsaasRefund(result.refundId);
      return NextResponse.json({ result: providerResult }, { status: 200, headers: noStore });
    }
    return NextResponse.json({ result }, { status: 200, headers: noStore });
  } catch (error) {
    if (error instanceof AdminAuthenticationError) return NextResponse.json({ error: "authentication_required" }, { status: 401, headers: noStore });
    if (error instanceof AdminAuthorizationError) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
    const known = error instanceof Error ? error.message : "";
    const conflicts = new Set(["review_not_open", "payment_not_eligible", "uncertain_order_not_eligible", "active_premium", "idempotency_conflict", "invalid_refund_amount", "refund_limit_exceeded", "refund_in_progress", "amount_mismatch_not_refundable"]);
    if (known === "order_not_found") return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
    if (["invalid_action_input", "invalid_refund_amount"].includes(known)) return NextResponse.json({ error: known }, { status: 400, headers: noStore });
    if (conflicts.has(known)) return NextResponse.json({ error: known }, { status: 409, headers: noStore });
    console.error("Admin sale action failed.");
    return NextResponse.json({ error: "sales_action_unavailable" }, { status: 503, headers: noStore });
  }
}
