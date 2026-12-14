import { NextRequest, NextResponse } from "next/server";
import { processStripeEvent, verifyStripeWebhook } from "@/lib/stripe-billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  let event;
  try {
    event = verifyStripeWebhook(rawBody, request.headers.get("stripe-signature"));
  } catch {
    return NextResponse.json({ error: "invalid_signature" }, { status: 400 });
  }
  try {
    await processStripeEvent(event);
    return NextResponse.json({ received: true });
  } catch {
    console.error("Stripe webhook processing failed; delivery must be retried.");
    return NextResponse.json({ error: "processing_failed" }, { status: 503 });
  }
}
