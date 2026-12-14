import { databasePool } from "@/lib/database";
import { lockGuildBilling } from "@/lib/billing";

function requiredNote(value: unknown) {
  if (typeof value !== "string") throw new Error("invalid_resolution_note");
  const note = value.trim();
  if (!note || note.length > 1000) throw new Error("invalid_resolution_note");
  return note;
}

/** Closes an open Stripe review without changing payment or subscription state. */
export async function resolveAdminStripeReview(orderId: string, rawNote: unknown, actorDiscordUserId: string) {
  const note = requiredNote(rawNote);
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const identity = await client.query<{ guildId: string }>(
      `SELECT "guildId" FROM "BillingPaymentOrder" WHERE id=$1 AND provider='STRIPE'`, [orderId],
    );
    if (!identity.rowCount) throw new Error("order_not_found");
    const guildId = identity.rows[0].guildId;
    await lockGuildBilling(client, guildId);
    const orderResult = await client.query<{
      id: string; guildId: string; status: string; reviewState: string | null;
    }>(
      `SELECT id,"guildId",status,"reviewState"::text AS "reviewState"
       FROM "BillingPaymentOrder" WHERE id=$1 AND "guildId"=$2 AND provider='STRIPE' FOR UPDATE`,
      [orderId, guildId],
    );
    const order = orderResult.rows[0];
    if (!order) throw new Error("order_not_found");
    if (order.reviewState !== "OPEN") throw new Error("review_not_open");

    const inflightRefund = await client.query(
      `SELECT 1 FROM "BillingPaymentRefund" WHERE "paymentOrderId"=$1 AND status IN ('REQUESTED','PROCESSING') LIMIT 1 FOR UPDATE`, [orderId],
    );
    if (inflightRefund.rowCount) throw new Error("refund_in_progress");

    const updated = await client.query(
      `UPDATE "BillingPaymentOrder"
       SET "reviewState"='RESOLVED',"resolutionNote"=$2,"reviewedAt"=NOW(),"reviewedBy"=$3,"updatedAt"=NOW()
       WHERE id=$1 AND provider='STRIPE' AND "reviewState"='OPEN'`, [orderId, note, actorDiscordUserId],
    );
    if (!updated.rowCount) throw new Error("review_not_open");

    await client.query(
      `INSERT INTO "BillingPaymentTimelineEntry" ("paymentOrderId",type,"occurredAt","fromStatus","toStatus",reason,"actorDiscordUserId",metadata)
       VALUES ($1,'ADMIN_ACTION',NOW(),$2,$2,'REVIEW_RESOLVED',$3,$4::jsonb)`,
      [orderId, order.status, actorDiscordUserId, JSON.stringify({ note, provider: "STRIPE" })],
    );
    await client.query(
      `INSERT INTO "AdminAuditLog" ("actorDiscordUserId","targetGuildId",action,reason,"beforeState","afterState",metadata)
       VALUES ($1,$2,'STRIPE_REVIEW_RESOLVED',$3,$4::jsonb,$5::jsonb,$6::jsonb)`,
      [actorDiscordUserId, guildId, note, JSON.stringify({ reviewState: "OPEN", status: order.status }), JSON.stringify({ reviewState: "RESOLVED", status: order.status }), JSON.stringify({ orderId })],
    );
    await client.query("COMMIT");
    return { orderId, reviewState: "RESOLVED" as const };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
