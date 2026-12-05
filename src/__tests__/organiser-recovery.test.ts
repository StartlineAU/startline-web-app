import { beforeEach, describe, expect, it, vi } from "vitest";

// What an organiser still owes after their event was paid out (#636).

const mocks = vi.hoisted(() => ({
  event: { findMany: vi.fn() },
  paymentAdjustment: { findUnique: vi.fn(), updateMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ default: mocks }));

import {
  adjustmentOwedCents,
  getOutstandingRecoveries,
  markRecovered,
  summariseRecovery,
  type RecoverableAdjustment,
} from "@/lib/organiser-recovery";

const CREATED = new Date("2026-11-30T00:00:00Z");
const NOW = new Date("2026-12-05T00:00:00Z");

const adj = (overrides: Partial<RecoverableAdjustment> = {}): RecoverableAdjustment => ({
  id: "adj-1",
  kind: "REFUND",
  stripeObjectId: "re_1",
  amountCents: 5000,
  feeCents: 0,
  disputeStatus: null,
  afterPayout: true,
  recoveredAt: null,
  createdAt: CREATED,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.paymentAdjustment.updateMany.mockResolvedValue({ count: 1 });
});

describe("adjustmentOwedCents", () => {
  it("owes a refund made after payout in full", () => {
    expect(adjustmentOwedCents(adj())).toBe(5000);
  });

  it("owes nothing before payout: the payout already took it off", () => {
    expect(adjustmentOwedCents(adj({ afterPayout: false }))).toBe(0);
  });

  it("owes a lost dispute with Stripe's dispute fee", () => {
    expect(adjustmentOwedCents(adj({ kind: "DISPUTE", disputeStatus: "LOST", feeCents: 2500 }))).toBe(7500);
  });

  it("owes nothing for a refund that failed in Stripe: the money never left", () => {
    expect(adjustmentOwedCents(adj({ refundFailedAt: CREATED }))).toBe(0);
  });

  it("owes nothing on an open or won dispute", () => {
    expect(adjustmentOwedCents(adj({ kind: "DISPUTE", disputeStatus: "OPEN", feeCents: 2500 }))).toBe(0);
    expect(adjustmentOwedCents(adj({ kind: "DISPUTE", disputeStatus: "WON" }))).toBe(0);
  });
});

describe("summariseRecovery", () => {
  it("is what is owed less what has been recovered", () => {
    const summary = summariseRecovery([
      adj({ id: "a", amountCents: 5000, recoveredAt: CREATED }),
      adj({ id: "b", amountCents: 3000 }),
      adj({ id: "c", kind: "DISPUTE", disputeStatus: "LOST", amountCents: 10000, feeCents: 2500 }),
      adj({ id: "d", kind: "DISPUTE", disputeStatus: "OPEN", amountCents: 9999 }),
    ]);

    expect(summary).toMatchObject({ owedCents: 20500, recoveredCents: 5000, outstandingCents: 15500 });
    // The open dispute owes nothing yet, so it is not listed.
    expect(summary.lines.map((l) => l.adjustmentId)).toEqual(["a", "b", "c"]);
  });
});

describe("getOutstandingRecoveries", () => {
  it("lists events with something outstanding, most owed first", async () => {
    mocks.event.findMany.mockResolvedValue([
      {
        id: "evt-small",
        title: "Small",
        organiser: { id: "org-1", orgName: "Apex" },
        paymentAdjustments: [adj({ id: "s", amountCents: 1000 })],
      },
      {
        id: "evt-paid-back",
        title: "Settled",
        organiser: { id: "org-1", orgName: "Apex" },
        paymentAdjustments: [adj({ id: "p", recoveredAt: CREATED })],
      },
      {
        id: "evt-big",
        title: "Big",
        organiser: { id: "org-2", orgName: "Coastal" },
        paymentAdjustments: [adj({ id: "g", amountCents: 9000 })],
      },
    ]);

    const owed = await getOutstandingRecoveries();

    expect(owed.map((e) => [e.eventId, e.outstandingCents])).toEqual([
      ["evt-big", 9000],
      ["evt-small", 1000],
    ]);
  });
});

describe("markRecovered", () => {
  const stored = (overrides: Partial<RecoverableAdjustment> = {}) => {
    const { id: _id, stripeObjectId: _s, createdAt: _c, ...rest } = adj(overrides);
    return { eventId: "evt-1", ...rest };
  };

  it("records an outstanding amount as recovered", async () => {
    mocks.paymentAdjustment.findUnique.mockResolvedValue(stored());
    expect(await markRecovered("adj-1", NOW)).toEqual({ eventId: "evt-1", cents: 5000 });
    expect(mocks.paymentAdjustment.updateMany).toHaveBeenCalledWith({
      where: { id: "adj-1", recoveredAt: null },
      data: { recoveredAt: NOW },
    });
  });

  it("refuses what is not owed, or already recovered", async () => {
    for (const row of [null, stored({ afterPayout: false }), stored({ recoveredAt: CREATED }), stored({ kind: "DISPUTE", disputeStatus: "OPEN" }), stored({ refundFailedAt: CREATED })]) {
      mocks.paymentAdjustment.findUnique.mockResolvedValue(row);
      expect(await markRecovered("adj-1", NOW)).toBeNull();
    }
    expect(mocks.paymentAdjustment.updateMany).not.toHaveBeenCalled();
  });

  it("reports nothing when another admin marked it a moment earlier", async () => {
    mocks.paymentAdjustment.findUnique.mockResolvedValue(stored());
    mocks.paymentAdjustment.updateMany.mockResolvedValue({ count: 0 });
    expect(await markRecovered("adj-1", NOW)).toBeNull();
  });
});
