const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const filename = require.resolve('../src/lib/stripe-dispute-status.ts');
const source = fs.readFileSync(filename, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function('module', 'exports', compiled)(loaded, loaded.exports);
const { getStripeDisputeDisplayStatus } = loaded.exports;

const signed = (providerEventType, disputeId, status, occurredAt) => ({
  providerEventType,
  occurredAt,
  webhookStatus: 'PROCESSED',
  metadata: { disputeId, ...(status ? { disputeStatus: status } : {}), disputeEvidenceSource: 'STRIPE_SIGNED_WEBHOOK' },
});

assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.created', 'du_1', 'needs_response', '2026-12-02T10:00:00Z'),
]), 'IN_PROGRESS');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.created', 'du_2', 'needs_response', '2026-12-02T10:00:00Z'),
  signed('charge.dispute.closed', 'du_2', 'won', '2026-12-02T11:00:00Z'),
]), 'WON');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.created', 'du_3', 'needs_response', '2026-12-02T10:00:00Z'),
  signed('charge.dispute.closed', 'du_3', 'lost', '2026-12-02T11:00:00Z'),
]), 'LOST');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.created', 'du_4', 'needs_response', '2026-12-02T10:00:00Z'),
  signed('charge.dispute.closed', 'du_4', null, '2026-12-02T11:00:00Z'),
]), null, 'a closed event without terminal status is not guessed');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_4a', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.updated', 'du_4a', null, '2026-12-02T11:01:00Z'),
]), 'WON', 'a later nonterminal event without status does not erase an explicit won status');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_4b', 'lost', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.updated', 'du_4b', null, '2026-12-02T11:01:00Z'),
]), 'LOST', 'a later nonterminal event without status does not erase an explicit lost status');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_4c', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.closed', 'du_4c', null, '2026-12-02T11:01:00Z'),
]), 'WON', 'status comes from prior explicit evidence, not the later statusless closed event');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_4d', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.closed', 'du_4d', 'lost', '2026-12-02T11:01:00Z'),
]), null, 'contradictory terminal events remain unknown even when one is newer');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.updated', 'du_4e', null, '2026-12-02T11:01:00Z'),
  signed('charge.dispute.closed', 'du_4e', 'won', '2026-12-02T11:00:00Z'),
]), 'WON', 'event input order does not override the explicit terminal evidence');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_reopened', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.updated', 'du_reopened', 'needs_response', '2026-12-02T11:01:00Z'),
  signed('charge.dispute.updated', 'du_reopened', null, '2026-12-02T11:02:00Z'),
]), 'IN_PROGRESS', 'later unknown evidence must not hide a reopened dispute');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_tie', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.funds_reinstated', 'du_tie', null, '2026-12-02T11:00:00Z'),
]), 'WON', 'a statusless event at the same time does not contradict an explicit outcome');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_5', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.closed', 'du_6', 'won', '2026-12-02T11:00:00Z'),
]), null, 'multiple final disputes are not collapsed to one outcome');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_7', 'lost', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.updated', 'du_8', 'under_review', '2026-12-02T11:01:00Z'),
]), 'IN_PROGRESS', 'any active dispute keeps the aggregate in progress');
assert.equal(getStripeDisputeDisplayStatus([{
  providerEventType: 'charge.dispute.closed',
  webhookStatus: 'PROCESSED',
  occurredAt: '2026-12-02T11:00:00Z',
  payload: { objectId: 'du_9', disputeStatus: 'lost' },
}]), 'LOST', 'processed sanitized webhook payload can provide signed status');
assert.equal(getStripeDisputeDisplayStatus([{
  providerEventType: 'charge.dispute.closed',
  webhookStatus: 'FAILED',
  occurredAt: '2026-12-02T11:00:00Z',
  payload: { objectId: 'du_10', disputeStatus: 'lost' },
}]), null, 'failed webhook delivery is not status evidence');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_11', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.closed', 'du_11', 'lost', '2026-12-02T11:00:00Z'),
]), null, 'conflicting evidence at the same time remains unknown');
assert.equal(getStripeDisputeDisplayStatus([{
  ...signed('charge.dispute.closed', 'du_12', 'won', '2026-12-02T11:00:00Z'), webhookStatus: 'FAILED',
}]), null, 'signed metadata from an unprocessed event is not sufficient');
assert.equal(getStripeDisputeDisplayStatus([
  signed('charge.dispute.closed', 'du_13', 'won', '2026-12-02T11:00:00Z'),
  signed('charge.dispute.funds_reinstated', 'du_13', 'won', '2026-12-02T11:00:00Z'),
]), 'WON', 'same-time events that agree on outcome do not conflict');
assert.equal(getStripeDisputeDisplayStatus([{
  ...signed('charge.dispute.closed', 'du_13a', 'won', '2026-12-02T11:00:00Z'),
  payload: { objectId: 'du_13a', disputeStatus: 'lost' },
}]), null, 'conflicting status copies within one event are not trusted');
assert.equal(getStripeDisputeDisplayStatus([{
  ...signed('charge.dispute.closed', 'du_14', 'won', '2026-12-02T11:00:00Z'),
  payload: { objectId: 'du_other', disputeStatus: 'won' },
}]), null, 'mismatched dispute identities are not trusted');

console.log('PASS Stripe dispute display status classification');
