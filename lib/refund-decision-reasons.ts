
import type { RefundDecisionReason, RefundType } from "@prisma/client";

export const APPROVE_REASONS = [
  "WITHIN_POLICY",
  "EVENT_CHANGED",
  "NOT_DELIVERED",
  "GOODWILL",
] as const satisfies readonly RefundDecisionReason[];

export const DECLINE_REASONS = [
  "OUTSIDE_POLICY",
  "OTHER",
] as const satisfies readonly RefundDecisionReason[];

export type ApproveReason = (typeof APPROVE_REASONS)[number];
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export const REFUND_REASON_LABEL: Record<RefundDecisionReason, string> = {
  WITHIN_POLICY: "Within our refund policy",
  EVENT_CHANGED: "We changed the event",
  NOT_DELIVERED: "We could not run the event as described",
  GOODWILL: "Goodwill, outside our policy",
  OUTSIDE_POLICY: "Outside our refund policy",
  OTHER: "Other",
};

export const REFUND_REASON_HINT: Record<RefundDecisionReason, string> = {
  WITHIN_POLICY: "Refunds the policy amount. The booking fee is not refunded.",
  EVENT_CHANGED:
    "The date, place or event changed. Refunds everything paid, booking fee included, from your account.",
  NOT_DELIVERED:
    "Refunds everything paid, booking fee included, from your account.",
  GOODWILL:
    "Refunds the whole ticket price from your account. The booking fee is not refunded.",
  OUTSIDE_POLICY: "No refund. Tell the athlete why in the note.",
  OTHER: "No refund. Tell the athlete why in the note.",
};

export function isApproveReason(reason: RefundDecisionReason): reason is ApproveReason {
  return (APPROVE_REASONS as readonly RefundDecisionReason[]).includes(reason);
}

export function isDeclineReason(reason: RefundDecisionReason): reason is DeclineReason {
  return (DECLINE_REASONS as readonly RefundDecisionReason[]).includes(reason);
}

export function refundTypeFor(reason: ApproveReason): RefundType {
  if (reason === "WITHIN_POLICY") return "POLICY";
  if (reason === "GOODWILL") return "TICKET";
  return "FULL";
}

export function refundNoteRequired(reason: RefundDecisionReason): boolean {
  return isDeclineReason(reason) || reason === "GOODWILL";
}

export const REFUND_NOTE_MAX = 2000;

export const UNMATCHED_STRIPE_REFUND_MESSAGE =
  "A refund on this payment was made in Stripe and not matched to an entry. Startline checks it before refunding again.";
