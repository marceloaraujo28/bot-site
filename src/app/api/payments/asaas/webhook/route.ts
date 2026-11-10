import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { processAsaasEvent } from "@/lib/asaas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const configured = process.env.ASAAS_WEBHOOK_TOKEN;
  const supplied = request.headers.get("asaas-access-token");
  if (!configured || !supplied || Buffer.byteLength(configured) !== Buffer.byteLength(supplied) || !timingSafeEqual(Buffer.from(configured), Buffer.from(supplied))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const event = await request.json().catch(() => null);
  if (!event || typeof event.event !== "string" || (typeof event.id !== "string" && typeof event.payment?.id !== "string")) return NextResponse.json({ error: "invalid_event" }, { status: 400 });
  try {
    await processAsaasEvent(event);
    return NextResponse.json({ received: true });
  } catch {
    console.error("Asaas webhook processing failed; delivery must be retried.");
    return NextResponse.json({ error: "processing_failed" }, { status: 503 });
  }
}
