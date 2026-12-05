import { describe, it, expect, vi, beforeEach } from "vitest";

// #580: saving the organisation's policy reaches only the listings that follow
// it. A listing with its own policy keeps it.

const mocks = vi.hoisted(() => ({
  executeRaw: vi.fn(),
  organiserUpdate: vi.fn(),
  eventUpdateMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const tx = {
    $executeRaw: mocks.executeRaw,
    organiser: { update: mocks.organiserUpdate },
    event: { updateMany: mocks.eventUpdateMany },
  };
  return { default: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } };
});

import { newEventRefundPolicy, saveOrganisationRefundPolicy } from "@/lib/organisation-refund-policy";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.executeRaw.mockResolvedValue(0);
  mocks.organiserUpdate.mockResolvedValue({});
  mocks.eventUpdateMany.mockResolvedValue({ count: 2 });
});

describe("saveOrganisationRefundPolicy", () => {
  it("freezes sold entries first, then updates only the listings that follow the organisation", async () => {
    const tiers = [{ daysBefore: 14, percent: 100 }];
    await saveOrganisationRefundPolicy("org-1", tiers, "Notes");

    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.organiserUpdate).toHaveBeenCalledWith({
      where: { id: "org-1" },
      data: { refundTiers: tiers, refundPolicy: "Notes" },
    });
    expect(mocks.eventUpdateMany).toHaveBeenCalledWith({
      where: { organiserId: "org-1", refundFollowsOrg: true },
      data: { refundTiers: tiers, refundPolicy: "Notes" },
    });
  });
});

// The organiser and admin create routes both start a new event from this.
describe("newEventRefundPolicy", () => {
  const ORG = { refundTiers: [{ daysBefore: 7, percent: 100 }], refundPolicy: "Org notes" };
  const SENT = [{ daysBefore: 30, percent: 50 }];

  it("takes the organisation's policy for a following event, whatever the editor sent", () => {
    expect(newEventRefundPolicy(ORG, { refundTiers: SENT, refundPolicy: "x" })).toEqual({
      refundFollowsOrg: true,
      refundTiers: ORG.refundTiers,
      refundPolicy: "Org notes",
    });
  });

  it("keeps an event's own policy and marks it as not following", () => {
    expect(newEventRefundPolicy(ORG, { refundFollowsOrg: false, refundTiers: SENT, refundPolicy: "Own" })).toEqual({
      refundFollowsOrg: false,
      refundTiers: SENT,
      refundPolicy: "Own",
    });
  });

  it("an own policy sent with no tiers means no change-of-mind refunds", () => {
    expect(newEventRefundPolicy(ORG, { refundFollowsOrg: false })).toEqual({
      refundFollowsOrg: false,
      refundTiers: [],
      refundPolicy: null,
    });
  });

  it("falls back to what the editor sent while the organisation has no policy", () => {
    expect(newEventRefundPolicy({ refundTiers: null, refundPolicy: null }, { refundTiers: SENT })).toEqual({
      refundFollowsOrg: true,
      refundTiers: SENT,
      refundPolicy: null,
    });
    expect(newEventRefundPolicy(null, {})).toEqual({ refundFollowsOrg: true, refundTiers: [], refundPolicy: null });
  });
});
