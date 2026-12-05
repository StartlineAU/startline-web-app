
export interface ReceiptRefundNotes {
  ticket: string | null;
  fee: string | null;
  total: string | null;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function receiptRefundNotes(input: {
  ticketCents: number;
  feeCents: number;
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
