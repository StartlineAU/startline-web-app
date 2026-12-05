import { describe, expect, it } from "vitest";
import { changeOfMindExplanation, refundTierFor, type RefundTier } from "@/lib/refund-policy";
import { receiptRefundNotes } from "@/lib/refund-itemisation";

// #621: a refund quote says why it is the amount it is. #492: the receipt says
// which parts of the payment come back.

const TIERED: RefundTier[] = [
  { daysBefore: 30, percent: 100 },
  { daysBefore: 14, percent: 50 },
];

describe("refundTierFor", () => {
  it("names the window each tier covers", () => {
    expect(refundTierFor(TIERED, 45)?.window).toBe("30 or more days before the event");
    expect(refundTierFor(TIERED, 30)?.window).toBe("30 or more days before the event");
    expect(refundTierFor(TIERED, 20)).toEqual({ tier: { daysBefore: 14, percent: 50 }, window: "14 to 29 days before the event" });
    expect(refundTierFor(TIERED, 14)?.tier.percent).toBe(50);
  });

  it("is null past the last window and for a policy with no tiers", () => {
    expect(refundTierFor(TIERED, 13)).toBeNull();
    expect(refundTierFor([], 100)).toBeNull();
  });

  it("describes a tier that runs right up to the start, and a one-day window", () => {
    expect(refundTierFor([{ daysBefore: 0, percent: 100 }], 3)?.window).toBe("any time up to 24 hours before the start");
    expect(refundTierFor([{ daysBefore: 7, percent: 100 }, { daysBefore: 0, percent: 25 }], 2)?.window).toBe(
      "less than 7 days before the event",
    );
    expect(refundTierFor([{ daysBefore: 8, percent: 100 }, { daysBefore: 7, percent: 50 }], 7)?.window).toBe(
      "7 days before the event",
    );
  });
});

describe("changeOfMindExplanation (#621)", () => {
  const base = { tiers: TIERED, ticketCents: 5000, feeCents: 342 };

  it("gives the percentage, the policy tier, the dollars and the booking fee", () => {
    expect(changeOfMindExplanation({ ...base, daysUntilEvent: 20 })).toBe(
      "50% back when you cancel 14 to 29 days before the event: $25.00 of the $50.00 ticket price. " +
        "The $3.42 booking fee is not refunded unless the event is cancelled. " +
        "The refund drops as the event gets closer.",
    );
  });

  it("says a full refund drops later when a stricter tier follows", () => {
    expect(changeOfMindExplanation({ ...base, daysUntilEvent: 40 })).toMatch(
      /^100% back when you cancel 30 or more days before the event: \$50\.00 of the \$50\.00 ticket price\..*drops/,
    );
  });

  it("does not warn of a drop when nothing stricter follows", () => {
    const text = changeOfMindExplanation({ ...base, tiers: [{ daysBefore: 0, percent: 100 }], daysUntilEvent: 3 });
    expect(text).toContain("100% back when you cancel any time up to 24 hours before the start");
    expect(text).not.toContain("drops");
  });

  it("leaves the booking fee out when the organiser absorbed it", () => {
    expect(changeOfMindExplanation({ ...base, feeCents: 0, daysUntilEvent: 20 })).not.toContain("booking fee");
  });

  it("explains no refund past the last window", () => {
    expect(changeOfMindExplanation({ ...base, daysUntilEvent: 5 })).toBe(
      "No refund when you cancel less than 14 days before the event. The $3.42 booking fee is not refunded unless the event is cancelled.",
    );
  });

  it("explains a policy with no change-of-mind refunds, and the 24-hour cutoff", () => {
    expect(changeOfMindExplanation({ ...base, tiers: [], daysUntilEvent: 60 })).toMatch(/no change-of-mind refunds/);
    expect(changeOfMindExplanation({ ...base, daysUntilEvent: 0, withinCutoff: true })).toMatch(
      /^No refund when you cancel within 24 hours of the start\./,
    );
  });

  it("explains a 0% tier by its own window", () => {
    const tiers = [{ daysBefore: 30, percent: 100 }, { daysBefore: 7, percent: 0 }];
    expect(changeOfMindExplanation({ ...base, tiers, daysUntilEvent: 10 })).toMatch(
      /^No refund when you cancel 7 to 29 days before the event\./,
    );
  });
});

describe("receiptRefundNotes (#492)", () => {
  it("says what comes back of the ticket, the booking fee and the total", () => {
    expect(receiptRefundNotes({ ticketCents: 5000, feeCents: 342, policyRefunds: true })).toEqual({
      ticket: "If you cancel: a share back under the refund policy below. If the event is cancelled: all of it.",
      fee: "Not refunded if you cancel. If the event is cancelled: all of it.",
      total: "All $53.42 comes back if the event is cancelled.",
    });
  });

  it("says the ticket is not refunded on change of mind when the policy pays nothing", () => {
    expect(receiptRefundNotes({ ticketCents: 5000, feeCents: 342, policyRefunds: false }).ticket).toBe(
      "Not refunded if you cancel. If the event is cancelled: all of it.",
    );
  });

  it("has no fee note when the organiser absorbed the fee, and no notes on a free entry", () => {
    expect(receiptRefundNotes({ ticketCents: 5000, feeCents: 0, policyRefunds: true })).toMatchObject({
      fee: null,
      total: "All $50.00 comes back if the event is cancelled.",
    });
    expect(receiptRefundNotes({ ticketCents: 0, feeCents: 0, policyRefunds: true })).toEqual({
      ticket: null,
      fee: null,
      total: null,
    });
  });
});
