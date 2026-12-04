/**
 * Which parts of a payment come back, line by line, for the registration
 * receipt (#492). The email used to say only "The booking fee is not refunded
 * unless the event is cancelled" under the policy, which left the athlete to
 * work out what that meant for their own ticket, fee and total.
 *
 * The rules are the ones the refund code applies:
 * - Change of mind returns a share of the ticket price under the policy, never
 *   the booking fee (lib/refund-policy.ts, terms 3.4).
 * - A cancelled event returns everything paid, booking fee included
 *   (lib/event-cancellation.ts).
 */

export interface ReceiptRefundNotes {
  ticket: string | null;
  fee: string | null;
  total: string | null;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function receiptRefundNotes(input: {
  ticketCents: number;
  /** The booking fee this athlete paid: 0 when the organiser absorbed it. */
  feeCents: number;
  /** The event has a change-of-mind policy with at least one paying tier. */
  policyRefunds: boolean;
}): ReceiptRefundNotes {
  const { ticketCents, feeCents, policyRefunds } = input;
  if (ticketCents <= 0) return { ticket: null, fee: null, total: null };
  return {
    ticket: policyRefunds
      ? "If you cancel: a share back under the refund policy below. If the event is cancelled: all of it."
      : "Not refunded if you cancel. If the event is cancelled: all of it.",
    fee: feeCents > 0 ? "Not refunded if you cancel. If the event is cancelled: all of it." : null,
    total: `All ${dollars(ticketCents + feeCents)} comes back if the event is cancelled.`,
  };
}
