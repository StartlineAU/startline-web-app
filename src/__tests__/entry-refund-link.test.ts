import { describe, expect, it } from "vitest";
import { REFUND_LINK_PROBLEM_MESSAGE, refundLinkProblem, type RefundLinkEntry } from "@/lib/entry-refund-link";

// A genuine refund link says why its entry cannot be refunded, rather than
// calling itself expired (#614).

const TODAY = "2026-06-01";
const entry = (over: Partial<RefundLinkEntry> = {}, event: Partial<RefundLinkEntry["event"]> = {}): RefundLinkEntry => ({
  registrationId: "reg-1",
  athleteName: "Harper Jones",
  athleteEmail: "harper@startline.test",
  status: "CONFIRMED",
  amountCents: 5000,
  ...over,
  event: {
    id: "evt-1", title: "Harbour 10K", eventDate: "2026-06-10", endDate: null,
    city: "Sydney", state: "NSW", status: "APPROVED", ...event,
  },
});

describe("refundLinkProblem", () => {
  it("is null for a confirmed paid entry to an event still ahead", () => {
    expect(refundLinkProblem(entry(), TODAY)).toBeNull();
    // The day itself still counts.
    expect(refundLinkProblem(entry({}, { eventDate: TODAY }), TODAY)).toBeNull();
  });

  it("names a cancelled event first, though its entries are already REFUNDED", () => {
    expect(refundLinkProblem(entry({ status: "REFUNDED" }, { status: "CANCELLED" }), TODAY)).toBe("cancelled");
  });

  it("tells a request in flight apart from a refund already made", () => {
    expect(refundLinkProblem(entry({ status: "REFUND_REQUESTED" }), TODAY)).toBe("requested");
    expect(refundLinkProblem(entry({ status: "REFUNDED" }), TODAY)).toBe("refunded");
  });

  it("refuses any other status, a free entry and a finished event", () => {
    expect(refundLinkProblem(entry({ status: "REMOVED" }), TODAY)).toBe("unavailable");
    expect(refundLinkProblem(entry({ amountCents: 0 }), TODAY)).toBe("free");
    expect(refundLinkProblem(entry({}, { eventDate: "2026-05-31" }), TODAY)).toBe("ended");
    // A multi-day event is still on until its last day.
    expect(refundLinkProblem(entry({}, { eventDate: "2026-05-30", endDate: "2026-06-01" }), TODAY)).toBeNull();
  });

  it("has a message for every problem", () => {
    for (const message of Object.values(REFUND_LINK_PROBLEM_MESSAGE)) expect(message.length).toBeGreaterThan(0);
  });
});
