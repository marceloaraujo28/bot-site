import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { processAsaasEvent } from "@/lib/asaas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function safeFailure(error: unknown) {
  const allowedCodes = new Set([
    "invalid_event", "missing_payment_id", "payment_identity_mismatch", "payment_not_received",
    "payment_not_confirmed", "unmatched_payment", "duplicate_event_conflict", "payment_order_changed",
    "provider_payment_invalid", "processing_failed",
  ]);
  const failureCode = error instanceof Error && allowedCodes.has(error.message) ? error.message : "processing_failed";
  const allowedNames = new Set(["Error", "TypeError", "RangeError"]);
  const failureName = error instanceof Error && allowedNames.has(error.name) ? error.name : "Error";
  return { failureCode, failureName };
}

export async function POST(request: NextRequest) {
  const configured = process.env.ASAAS_WEBHOOK_TOKEN;
  const supplied = request.headers.get("asaas-access-token");
  if (!configured || !supplied || Buffer.byteLength(configured) !== Buffer.byteLength(supplied) || !timingSafeEqual(Buffer.from(configured), Buffer.from(supplied))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const event = await request.json().catch(() => null);
  if (!event || typeof event.event !== "string" || (typeof event.id !== "string" && typeof event.payment?.id !== "string" && typeof event.checkout?.id !== "string")) return NextResponse.json({ error: "invalid_event" }, { status: 400 });
  try {
    await processAsaasEvent(event);
    return NextResponse.json({ received: true });
  } catch (error) {
    const failure = safeFailure(error);
    console.error("Asaas webhook processing failed; delivery must be retried.", failure);
    return NextResponse.json({ error: "processing_failed" }, { status: 503 });
  }
}
