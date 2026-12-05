
import type Stripe from "stripe";

export const REFUND_APPLICATION_FEE = false;

export interface RefundRequest {
  chargeId: string;
  amountCents: number;
  idempotencyKey: string;
  hasTransfer: boolean;
  hasApplicationFee: boolean;
  refundApplicationFee?: boolean;
  metadata?: Record<string, string>;
}

export function buildRefundParams(
  request: RefundRequest,
): [Stripe.RefundCreateParams, Stripe.RequestOptions] {
  if (!Number.isInteger(request.amountCents) || request.amountCents <= 0) {
    throw new Error(
      `Refund amount must be a positive whole number of cents, got ${request.amountCents}.`,
    );
  }
  return [
    {
      charge: request.chargeId,
      amount: request.amountCents,
      ...(request.hasTransfer ? { reverse_transfer: true } : {}),
      ...(request.hasApplicationFee
        ? { refund_application_fee: request.refundApplicationFee ?? REFUND_APPLICATION_FEE }
        : {}),
      ...(request.metadata ? { metadata: request.metadata } : {}),
    },
    { idempotencyKey: request.idempotencyKey },
  ];
}

export interface EntryRefundInput {
  amountCents: number;
  platformFeeCents: number;
  feeStructure: string;
  refundAmountCents: number | null;
}

export function entryPaidCents(
  input: Pick<EntryRefundInput, "amountCents" | "platformFeeCents" | "feeStructure">,
): number {
  return input.feeStructure === "athlete"
    ? input.amountCents + input.platformFeeCents
    : input.amountCents;
}

export function isOutsidePolicyRefund(input: EntryRefundInput): boolean {
  return input.refundAmountCents === 0;
}

export function entryRefundAmountCents(input: EntryRefundInput): number {
  const paid = entryPaidCents(input);
  const snapshot = input.refundAmountCents;
  if (snapshot == null) return Math.max(0, paid);
  return Math.max(0, Math.min(snapshot, paid));
}

export function entryCancellationOwedCents(
  input: EntryRefundInput & { status: string },
): number {
  const paid = entryPaidCents(input);
  const alreadyRefunded = input.status === "REFUNDED" ? (input.refundAmountCents ?? paid) : 0;
  return Math.max(0, paid - alreadyRefunded);
}
