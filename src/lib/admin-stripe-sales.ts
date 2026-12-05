import "server-only";

import { databasePool } from "@/lib/database";
import { getStripeDisputeDisplayStatus } from "@/lib/stripe-dispute-status";

export type AdminStripeSale = {
  id: string;
  guildId: string;
  guildName: string | null;
  amountCents: string;
  currency: string;
  durationMonths: number;
  status: string;
  reviewState: string | null;
  reviewReason: string | null;
  reviewNotes: string | null;
  environment: string;
  providerCheckoutId: string | null;
  providerInvoiceId: string | null;
  providerPaymentId: string | null;
  providerSubscriptionId: string | null;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean | null;
  paidAt: Date | null;
  createdAt: Date;
  refundedCents: string;
  netCents: string | null;
  disputeStatus: "IN_PROGRESS" | "WON" | "LOST" | null;
  timeline: Array<Record<string, unknown>>;
};

export type AdminStripeTotals = {
  environment: string;
  currency: string;
  grossCents: string;
  refundedCents: string;
  netCents: string;
  paidCount: string;
  pendingCount: string;
  reviewCount: string;
};

const RECEIVED = `(p."paidAt" IS NOT NULL OR p.status IN ('PAID','REFUNDED','PARTIALLY_REFUNDED','DISPUTED'))`;
// A refund-only review is financially accountable when the Stripe refund ledger
// has authoritative completed-refund evidence, or when a failed/canceled refund
// has been explicitly reviewed and resolved.
const REFUND_ONLY_REVIEW = `(p."reviewReason"='REFUND_OR_DISPUTE' AND EXISTS (
  SELECT 1 FROM "BillingPaymentTimelineEntry" r WHERE r."paymentOrderId"=p.id AND r.reason='REFUND_OR_DISPUTE'
  AND (r."providerEventType"='charge.refunded' OR r."providerEventType" LIKE 'refund.%')
) AND EXISTS (
  SELECT 1 FROM "BillingPaymentRefund" rf WHERE rf."paymentOrderId"=p.id AND (
    rf.status='DONE' OR (rf.status='FAILED' AND p."reviewState"='RESOLVED')
  )
) AND NOT EXISTS (
  SELECT 1 FROM "BillingPaymentRefund" pending WHERE pending."paymentOrderId"=p.id
  AND pending.status IN ('REQUESTED','PROCESSING')
) AND NOT EXISTS (
  SELECT 1 FROM "BillingPaymentTimelineEntry" d WHERE d."paymentOrderId"=p.id AND d."providerEventType" LIKE 'charge.dispute.%'
) AND NOT EXISTS (
  SELECT 1 FROM "BillingPaymentTimelineEntry" m WHERE m."paymentOrderId"=p.id
  AND m.reason='REFUND_OR_DISPUTE' AND m.metadata->>'reconciliationMismatch'='true'
))`;
// An administrative resolution alone is not financial evidence. A dispute
// review can re-enter the ledger only after every distinct dispute has an
// authoritative `charge.dispute.closed` event whose signed event payload says
// status=won. Historical webhook replays enrich the linked sanitized webhook
// payload with that status; DISPUTE_NO_CURRENT_RISK is deliberately not considered.
const RESOLVED_WON_DISPUTE_REVIEW = `(p."reviewReason"='REFUND_OR_DISPUTE' AND p."reviewState"='RESOLVED'
  AND EXISTS (
    SELECT 1 FROM "BillingPaymentTimelineEntry" d WHERE d."paymentOrderId"=p.id
      AND d."providerEventType" LIKE 'charge.dispute.%'
  ) AND NOT EXISTS (
    SELECT 1 FROM "BillingPaymentRefund" pending WHERE pending."paymentOrderId"=p.id
      AND pending.status IN ('REQUESTED','PROCESSING')
  ) AND NOT EXISTS (
    SELECT 1 FROM "BillingPaymentTimelineEntry" m WHERE m."paymentOrderId"=p.id
      AND m.reason='REFUND_OR_DISPUTE' AND m.metadata->>'reconciliationMismatch'='true'
  ) AND NOT EXISTS (
    SELECT 1 FROM "BillingPaymentTimelineEntry" d
    LEFT JOIN "BillingWebhookEvent" dw ON dw.id=d."webhookEventId"
    WHERE d."paymentOrderId"=p.id AND d."providerEventType" LIKE 'charge.dispute.%'
      AND NOT EXISTS (
        SELECT 1 FROM "BillingPaymentTimelineEntry" won
        LEFT JOIN "BillingWebhookEvent" ww ON ww.id=won."webhookEventId"
        WHERE won."paymentOrderId"=p.id AND won."providerEventType"='charge.dispute.closed'
          AND won.reason='DISPUTE_NO_CURRENT_RISK'
          AND COALESCE(won.metadata->>'disputeId',ww.payload->>'objectId')
            = COALESCE(d.metadata->>'disputeId',dw.payload->>'objectId')
          AND COALESCE(won.metadata->>'disputeStatus',ww.payload->>'disputeStatus')='won'
      )
  ) AND NOT EXISTS (
    SELECT 1 FROM "BillingPaymentTimelineEntry" c
    LEFT JOIN "BillingWebhookEvent" cw ON cw.id=c."webhookEventId"
    WHERE c."paymentOrderId"=p.id AND c."providerEventType"='charge.dispute.closed'
      AND COALESCE(c.metadata->>'disputeStatus',cw.payload->>'disputeStatus','') <> 'won'
  ) AND NOT EXISTS (
    SELECT 1 FROM "BillingPaymentTimelineEntry" l
    LEFT JOIN "BillingWebhookEvent" lw ON lw.id=l."webhookEventId"
    WHERE l."paymentOrderId"=p.id AND l."providerEventType" LIKE 'charge.dispute.%'
      AND COALESCE(l.metadata->>'disputeStatus',lw.payload->>'disputeStatus')='lost'
  )
)`;
const FINANCIALLY_RESOLVED_REVIEW = `(${REFUND_ONLY_REVIEW} OR ${RESOLVED_WON_DISPUTE_REVIEW})`;
const HAS_REVIEW_HISTORY = `((p."reviewState" IS NOT NULL AND NOT ${FINANCIALLY_RESOLVED_REVIEW}) OR
  (p."reviewReason" IS NOT NULL AND NOT ${FINANCIALLY_RESOLVED_REVIEW}) OR p.status IN ('REVIEW','DISPUTED') OR EXISTS (
  SELECT 1 FROM "BillingPaymentTimelineEntry" e WHERE e."paymentOrderId"=p.id
  AND (e.reason IN ('PAID_AFTER_EXPIRY','ACTIVE_PREMIUM','AMOUNT_MISMATCH','UNMATCHED_PAYMENT','PAYMENT_MISMATCH','DUPLICATE_PAYMENT','MANUAL_REVIEW') OR
    (e.reason='REFUND_OR_DISPUTE' AND NOT ${FINANCIALLY_RESOLVED_REVIEW}))
))`;
const ACCOUNTABLE = `(${RECEIVED} AND NOT ${HAS_REVIEW_HISTORY})`;

/** Read-only local ledger view. This function never contacts Stripe. */
export async function getAdminStripeSales(options: { page?: number; search?: string } = {}) {
  const pageSize = 10;
  const page = Number.isSafeInteger(options.page) ? Math.max(1, Math.min(options.page!, 1_000_000)) : 1;
  const search = (options.search ?? "").trim().slice(0, 100);
  const searchClause = search ? ` AND (
    strpos(lower(p.id),lower($1)) > 0 OR strpos(lower(p."guildId"),lower($1)) > 0 OR
    strpos(lower(COALESCE(g."guildName",'')),lower($1)) > 0 OR strpos(lower(COALESCE(p."providerPaymentId",'')),lower($1)) > 0 OR
    strpos(lower(COALESCE(p."providerCheckoutId",'')),lower($1)) > 0 OR strpos(lower(p.status::text),lower($1)) > 0
  )` : "";
  const [totalsResult, countResult] = await Promise.all([
    databasePool.query<AdminStripeTotals>(
      `WITH refunds AS (
         SELECT "paymentOrderId", upper(currency) AS currency, SUM("amountCents") FILTER (WHERE status='DONE') AS amount
         FROM "BillingPaymentRefund" GROUP BY "paymentOrderId", upper(currency)
       )
       SELECT p.environment, upper(p.currency) AS currency,
         COALESCE(SUM(p."amountCents") FILTER (WHERE ${ACCOUNTABLE}),0)::text AS "grossCents",
         COALESCE(SUM(COALESCE(r.amount,0)) FILTER (WHERE ${ACCOUNTABLE}),0)::text AS "refundedCents",
         COALESCE(SUM(p."amountCents"-COALESCE(r.amount,0)) FILTER (WHERE ${ACCOUNTABLE}),0)::text AS "netCents",
         COUNT(*) FILTER (WHERE ${ACCOUNTABLE})::text AS "paidCount",
         COUNT(*) FILTER (WHERE p.status IN ('CREATING','PENDING','UNCERTAIN'))::text AS "pendingCount",
         COUNT(*) FILTER (WHERE p.status IN ('REVIEW','DISPUTED') OR p."reviewState"='OPEN')::text AS "reviewCount"
       FROM "BillingPaymentOrder" p LEFT JOIN refunds r ON r."paymentOrderId"=p.id AND r.currency=upper(p.currency)
       WHERE p.provider='STRIPE'
       GROUP BY p.environment, upper(p.currency) ORDER BY p.environment, upper(p.currency)`
    ),
    databasePool.query<{ totalCount: string }>(
      `SELECT COUNT(*)::text AS "totalCount" FROM "BillingPaymentOrder" p
       LEFT JOIN "Guilds" g ON g."guildID"=p."guildId"
       WHERE p.provider='STRIPE'${searchClause}`,
      search ? [search] : []
    ),
  ]);
  const totalCount = Number(countResult.rows[0]?.totalCount ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const currentPage = Math.min(page, totalPages);
  const orderValues: unknown[] = search ? [search, pageSize, (currentPage - 1) * pageSize] : [pageSize, (currentPage - 1) * pageSize];
  const limitParam = search ? "$2" : "$1";
  const offsetParam = search ? "$3" : "$2";
  const ordersResult = await databasePool.query<AdminStripeSale>(
      `WITH refunds AS (
         SELECT "paymentOrderId", upper(currency) AS currency, COALESCE(SUM("amountCents") FILTER (WHERE status='DONE'),0)::text AS amount
         FROM "BillingPaymentRefund" GROUP BY "paymentOrderId", upper(currency)
       )
       SELECT p.id,p."guildId",g."guildName",p."amountCents"::text AS "amountCents",upper(p.currency) AS currency,
         p."durationMonths",p.status,p."reviewState"::text AS "reviewState",p."reviewReason"::text AS "reviewReason",p."reviewNotes",
         p.environment,p."providerCheckoutId",p."providerInvoiceId",p."providerPaymentId",
         s."externalSubscriptionId" AS "providerSubscriptionId",s.status::text AS "subscriptionStatus",s."cancelAtPeriodEnd",
         p."paidAt",p."createdAt",COALESCE(r.amount,'0') AS "refundedCents",
         CASE WHEN ${ACCOUNTABLE} THEN (p."amountCents"-COALESCE(r.amount,'0')::bigint)::text ELSE NULL END AS "netCents"
       FROM "BillingPaymentOrder" p
       LEFT JOIN "Guilds" g ON g."guildID"=p."guildId"
       LEFT JOIN "BillingSubscription" s ON s.id=p."subscriptionId"
       LEFT JOIN refunds r ON r."paymentOrderId"=p.id AND r.currency=upper(p.currency)
       WHERE p.provider='STRIPE'${searchClause}
       ORDER BY p."createdAt" DESC,p.id DESC LIMIT ${limitParam} OFFSET ${offsetParam}`,
      orderValues
    );
  const orders = ordersResult.rows;
  const ids = orders.map((order) => order.id);
  if (!ids.length) return { totals: totalsResult.rows, orders, page: currentPage, pageSize, totalCount, totalPages, search };

  const timelineResult = await databasePool.query<Record<string, unknown>>(
    `SELECT ('timeline:'||t.id::text) AS key,t."paymentOrderId" AS "orderId",'timeline' AS source,
       COALESCE(t."occurredAt",t."recordedAt") AS "occurredAt",t.type::text AS kind,t."fromStatus",t."toStatus",t.metadata,
       t."providerEventType",t.reason,t."actorDiscordUserId",t."webhookEventId",w.status::text AS "webhookStatus",
       w."externalEventId",w.payload
     FROM "BillingPaymentTimelineEntry" t
     LEFT JOIN "BillingWebhookEvent" w ON w.id=t."webhookEventId" AND w."paymentOrderId"=t."paymentOrderId"
     WHERE t."paymentOrderId"=ANY($1::text[])
     UNION ALL
     SELECT ('webhook:'||w.id::text) AS key,w."paymentOrderId" AS "orderId",'webhook' AS source,
       COALESCE(w."providerEventAt",w."processedAt" AT TIME ZONE 'UTC',w."receivedAt" AT TIME ZONE 'UTC') AS "occurredAt",
       'WEBHOOK' AS kind,NULL::text AS "fromStatus",NULL::text AS "toStatus",NULL::jsonb AS metadata,w."providerEventType",NULL::text AS reason,
       NULL::text AS "actorDiscordUserId",w.id AS "webhookEventId",w.status::text AS "webhookStatus",w."externalEventId",w.payload
     FROM "BillingWebhookEvent" w
     WHERE w."paymentOrderId"=ANY($1::text[]) AND w.provider='STRIPE' AND NOT EXISTS (
       SELECT 1 FROM "BillingPaymentTimelineEntry" t WHERE t."paymentOrderId"=w."paymentOrderId" AND t."webhookEventId"=w.id
     ) ORDER BY "occurredAt" DESC NULLS LAST LIMIT 1000`, [ids]
  );
  const timelines = new Map<string, Array<Record<string, unknown>>>();
  for (const event of timelineResult.rows) {
    const orderId = String(event.orderId);
    const list = timelines.get(orderId) ?? [];
    list.push(event);
    timelines.set(orderId, list);
  }
  // Status must use the complete dispute history, not the bounded display
  // timeline: unrelated recent events can otherwise hide an older dispute.
  const disputeResult = await databasePool.query<Record<string, unknown>>(
    `SELECT w."paymentOrderId" AS "orderId",w."providerEventType",w.status::text AS "webhookStatus",
       COALESCE(w."providerEventAt",w."receivedAt") AS "occurredAt",w.payload,t.metadata
     FROM "BillingWebhookEvent" w
     LEFT JOIN "BillingPaymentTimelineEntry" t ON t."webhookEventId"=w.id
       AND t."paymentOrderId"=w."paymentOrderId" AND t."providerEventType"=w."providerEventType"
     WHERE w."paymentOrderId"=ANY($1::text[]) AND w.provider='STRIPE'
       AND w.status='PROCESSED' AND w."providerEventType" LIKE 'charge.dispute.%'`, [ids],
  );
  const disputes = new Map<string, Array<Record<string, unknown>>>();
  for (const event of disputeResult.rows) {
    const orderId = String(event.orderId);
    const list = disputes.get(orderId) ?? [];
    list.push(event);
    disputes.set(orderId, list);
  }
  return { totals: totalsResult.rows, orders: orders.map((order) => {
    const timeline = timelines.get(order.id) ?? [];
    return { ...order, disputeStatus: getStripeDisputeDisplayStatus(disputes.get(order.id) ?? []), timeline };
  }), page: currentPage, pageSize, totalCount, totalPages, search };
}
