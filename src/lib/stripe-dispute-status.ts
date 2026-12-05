export type StripeDisputeDisplayStatus = "IN_PROGRESS" | "WON" | "LOST";

type DisputeEvidenceRow = {
  providerEventType?: unknown;
  webhookStatus?: unknown;
  occurredAt?: unknown;
  metadata?: unknown;
  payload?: unknown;
};

const STRIPE_DISPUTE_STATUSES = new Set([
  "warning_needs_response",
  "needs_response",
  "under_review",
  "warning_under_review",
  "won",
  "lost",
]);
const ACTIVE_STATUSES = new Set([
  "warning_needs_response",
  "needs_response",
  "under_review",
  "warning_under_review",
]);

/**
 * Classify only persisted, processed Stripe webhook evidence. A closed event
 * without its signed terminal status cannot establish an outcome by itself.
 * We avoid a final order-wide outcome when several dispute IDs exist because
 * one charge can be disputed more than once and incomplete history is unsafe.
 */
export function getStripeDisputeDisplayStatus(
  rows: DisputeEvidenceRow[],
): StripeDisputeDisplayStatus | null {
  const disputes = new Map<string, {
    status: string | null;
    eventType: string;
    time: number;
    ambiguous: boolean;
    terminalStatus: "won" | "lost" | null;
    conflictingTerminalStatuses: boolean;
    latestKnownStatus: string | null;
    latestKnownTime: number;
  }>();
  let sawDisputeEventWithoutId = false;

  for (const row of rows) {
    const eventType = typeof row.providerEventType === "string" ? row.providerEventType : "";
    if (!eventType.startsWith("charge.dispute.")) continue;

    const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {};
    const payload = row.payload && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {};
    const metadataId = typeof metadata.disputeId === "string" ? metadata.disputeId : null;
    const webhookId = typeof payload.objectId === "string" ? payload.objectId : null;
    const disputeId = metadataId || webhookId;
    const signedMetadata = metadata.disputeEvidenceSource === "STRIPE_SIGNED_WEBHOOK";
    const processedWebhook = row.webhookStatus === "PROCESSED" && webhookId !== null;
    if (row.webhookStatus !== "PROCESSED" || (!signedMetadata && !processedWebhook)) continue;
    if (metadataId && webhookId && metadataId !== webhookId) {
      sawDisputeEventWithoutId = true;
      continue;
    }
    if (!disputeId) {
      sawDisputeEventWithoutId = true;
      continue;
    }

    const metadataStatus = typeof metadata.disputeStatus === "string" ? metadata.disputeStatus : null;
    const payloadStatus = typeof payload.disputeStatus === "string" ? payload.disputeStatus : null;
    const knownMetadataStatus = metadataStatus && STRIPE_DISPUTE_STATUSES.has(metadataStatus) ? metadataStatus : null;
    const knownPayloadStatus = payloadStatus && STRIPE_DISPUTE_STATUSES.has(payloadStatus) ? payloadStatus : null;
    const status = knownMetadataStatus
      ? metadataStatus
      : knownPayloadStatus;
    const parsedTime = row.occurredAt ? new Date(String(row.occurredAt)).getTime() : 0;
    const time = Number.isFinite(parsedTime) ? parsedTime : 0;
    const current = disputes.get(disputeId);
    const rowHasConflictingStatuses = knownMetadataStatus !== null
      && knownPayloadStatus !== null
      && knownMetadataStatus !== knownPayloadStatus;
    const rowTerminalStatus = status === "won" || status === "lost" ? status : null;
    if (!current) {
      disputes.set(disputeId, {
        status: rowHasConflictingStatuses ? null : status,
        eventType,
        time,
        ambiguous: rowHasConflictingStatuses,
        terminalStatus: rowTerminalStatus,
        conflictingTerminalStatuses: false,
        latestKnownStatus: rowHasConflictingStatuses ? null : status,
        latestKnownTime: status ? time : -1,
      });
      continue;
    }

    const conflictingTerminalStatuses = current.conflictingTerminalStatuses
      || (current.terminalStatus !== null && rowTerminalStatus !== null && current.terminalStatus !== rowTerminalStatus);
    const terminalStatus = current.terminalStatus ?? rowTerminalStatus;
    const statusTieConflict = status !== null && current.latestKnownStatus !== null
      && time === current.latestKnownTime && status !== current.latestKnownStatus;
    const ambiguous = current.ambiguous || rowHasConflictingStatuses || statusTieConflict;
    const latestKnownStatus = status && time > current.latestKnownTime ? status : current.latestKnownStatus;
    const latestKnownTime = status && time > current.latestKnownTime ? time : current.latestKnownTime;
    if (time > current.time) {
      disputes.set(disputeId, {
        status: rowHasConflictingStatuses ? null : status,
        eventType,
        time,
        ambiguous,
        terminalStatus,
        conflictingTerminalStatuses,
        latestKnownStatus,
        latestKnownTime,
      });
    } else if (time === current.time && ((status !== null && current.status !== null && status !== current.status) || rowHasConflictingStatuses)) {
      disputes.set(disputeId, {
        ...current,
        status: null,
        ambiguous: true,
        terminalStatus,
        conflictingTerminalStatuses,
        latestKnownStatus,
        latestKnownTime,
      });
    } else {
      disputes.set(disputeId, { ...current, terminalStatus, conflictingTerminalStatuses, ambiguous, latestKnownStatus, latestKnownTime });
    }
  }

  if (sawDisputeEventWithoutId || disputes.size === 0) return null;
  const latest = [...disputes.values()];
  if (latest.some((item) => item.conflictingTerminalStatuses)) return null;
  if (latest.some((item) => item.latestKnownStatus !== null && ACTIVE_STATUSES.has(item.latestKnownStatus)
    && !(item.eventType === "charge.dispute.closed" && item.status === null))) return "IN_PROGRESS";
  if (latest.length !== 1) return null;

  const single = latest[0];
  if (single.ambiguous) return null;
  if (single.terminalStatus === "won") return "WON";
  if (single.terminalStatus === "lost") return "LOST";
  // A signed created event with no status is reliable evidence that a dispute
  // existed, but it does not establish how it ended.
  if (single.eventType === "charge.dispute.created" && single.status === null) return "IN_PROGRESS";
  return null;
}
