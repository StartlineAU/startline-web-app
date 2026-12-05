import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

// A refund Stripe accepted can fail days later (a closed card). The entry must
// not stay plain REFUNDED and admins must hear about it (#636).

const mocks = vi.hoisted(() => ({
  registration: { findMany: vi.fn(), updateMany: vi.fn() },
  paymentAdjustment: { updateMany: vi.fn(), findUnique: vi.fn() },
  sendAlert: vi.fn(),
  recipients: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  default: { registration: mocks.registration, paymentAdjustment: mocks.paymentAdjustment },
}));
vi.mock("@/lib/email", () => ({ sendPaymentAdjustmentEmails: mocks.sendAlert }));
vi.mock("@/lib/admin-notification-recipients", () => ({ listAdminReviewRecipients: mocks.recipients }));

import {
  describeRefundFailure,
  getUnresolvedFailedRefunds,
  handleRefundUpdated,
  resolveFailedRefund,
} from "@/lib/refund-failures";

const NOW = new Date("2026-12-05T01:00:00Z");

const refund = (overrides: Partial<Stripe.Refund> = {}) =>
  ({
    id: "re_1",
    amount: 10540,
    status: "failed",
    failure_reason: "expired_or_canceled_card",
    metadata: { registrationId: "reg-1", reason: "event_cancelled" },
    ...overrides,
  }) as Stripe.Refund;

const entry = (id: string) => ({
  id,
  athleteName: `Athlete ${id}`,
  athleteEmail: `${id}@x.test`,
  stripePaymentIntentId: "pi_1",
  event: { title: "Harbour 10K", organiser: { orgName: "Apex" } },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.registration.findMany.mockResolvedValue([entry("reg-1")]);
  mocks.registration.updateMany.mockResolvedValue({ count: 1 });
  mocks.paymentAdjustment.updateMany.mockResolvedValue({ count: 0 });
  mocks.paymentAdjustment.findUnique.mockResolvedValue(null);
  mocks.recipients.mockResolvedValue(["ops@startlineau.com"]);
  mocks.sendAlert.mockResolvedValue(undefined);
});

describe("handleRefundUpdated", () => {
  it.each(["pending", "succeeded", "canceled", "requires_action"])("ignores a refund moving to %s", async (status) => {
    await handleRefundUpdated(refund({ status }), NOW);
    expect(mocks.registration.findMany).not.toHaveBeenCalled();
    expect(mocks.sendAlert).not.toHaveBeenCalled();
  });

  it("finds the entries by the refund id, whichever kind of refund it was", async () => {
    await handleRefundUpdated(refund(), NOW);
    expect(mocks.registration.findMany.mock.calls[0][0].where).toEqual({
      OR: [{ stripeRefundId: "re_1" }, { cancelRefundId: "re_1" }],
      refundFailedAt: null,
    });
  });

  it("flags every entry the refund covered, with Stripe's reason", async () => {
    mocks.registration.findMany.mockResolvedValue([entry("reg-1"), entry("reg-2")]);
    mocks.registration.updateMany.mockResolvedValue({ count: 2 });

    await handleRefundUpdated(refund(), NOW);

    expect(mocks.registration.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["reg-1", "reg-2"] }, refundFailedAt: null },
      data: { refundFailedAt: NOW, refundFailureReason: "expired_or_canceled_card", refundFailureResolvedAt: null },
    });
  });

  it("emails every admin what failed, why, and who is owed", async () => {
    await handleRefundUpdated(refund(), NOW);

    expect(mocks.sendAlert).toHaveBeenCalledTimes(1);
    const [to, alert] = mocks.sendAlert.mock.calls[0];
    expect(to).toEqual(["ops@startlineau.com"]);
    expect(alert).toMatchObject({ heading: "Refund failed", tone: "danger", eventTitle: "Harbour 10K", organiserName: "Apex" });
    expect(alert.sub).toContain("the card is expired or cancelled");
    expect(alert.items).toEqual(
      expect.arrayContaining([
        { label: "Refund", value: "$105.40 (re_1)" },
        { label: "Athlete", value: "Athlete reg-1 <reg-1@x.test>" },
      ]),
    );
  });

  it("does nothing for a refund that is not on any entry, or already flagged", async () => {
    mocks.registration.findMany.mockResolvedValue([]);
    await handleRefundUpdated(refund(), NOW);
    expect(mocks.registration.updateMany).not.toHaveBeenCalled();
    expect(mocks.sendAlert).not.toHaveBeenCalled();
  });

  it("alerts once when Stripe delivers the event twice at the same time", async () => {
    mocks.registration.updateMany.mockResolvedValue({ count: 0 });
    await handleRefundUpdated(refund(), NOW);
    expect(mocks.sendAlert).not.toHaveBeenCalled();
  });

  it("keeps the flag when the alert cannot be sent, so Stripe is not asked to redeliver", async () => {
    mocks.sendAlert.mockRejectedValue(new Error("Resend down"));
    await expect(handleRefundUpdated(refund(), NOW)).resolves.toBeUndefined();
    expect(mocks.registration.updateMany).toHaveBeenCalledTimes(1);
  });

  it("marks a dashboard refund's adjustment failed, so it is neither owed nor taken off the payout", async () => {
    await handleRefundUpdated(refund(), NOW);
    expect(mocks.paymentAdjustment.updateMany).toHaveBeenCalledWith({
      where: { stripeObjectId: "re_1", kind: "REFUND", refundFailedAt: null },
      data: { refundFailedAt: NOW, unallocatedCents: 0 },
    });
  });

  it("alerts admins about a failed dashboard refund that matched no entry", async () => {
    mocks.registration.findMany.mockResolvedValue([]);
    mocks.paymentAdjustment.updateMany.mockResolvedValue({ count: 1 });
    mocks.paymentAdjustment.findUnique.mockResolvedValue({
      event: { title: "Harbour 10K", organiser: { orgName: "Apex" } },
    });

    await handleRefundUpdated(refund({ payment_intent: "pi_9" }), NOW);

    expect(mocks.registration.updateMany).not.toHaveBeenCalled();
    const [, alert] = mocks.sendAlert.mock.calls[0];
    expect(alert).toMatchObject({ eventTitle: "Harbour 10K", organiserName: "Apex" });
    expect(alert.sub).toContain("matched no entry");
    expect(alert.items).toEqual(
      expect.arrayContaining([
        { label: "Athlete", value: "Not matched to an entry" },
        { label: "Payment", value: "pi_9" },
      ]),
    );
  });

  it("records a missing reason as unknown", async () => {
    await handleRefundUpdated(refund({ failure_reason: undefined }), NOW);
    expect(mocks.registration.updateMany.mock.calls[0][0].data.refundFailureReason).toBe("unknown");
  });
});

describe("describeRefundFailure", () => {
  it("puts Stripe's codes in words, and falls back to the code itself", () => {
    expect(describeRefundFailure("lost_or_stolen_card")).toBe("the card was reported lost or stolen");
    expect(describeRefundFailure(null)).toBe("Stripe gave no reason");
    expect(describeRefundFailure("some_new_code")).toBe("some new code");
  });
});

describe("failed refunds on the admin side", () => {
  it("lists only unresolved failures, with the refund that failed", async () => {
    mocks.registration.findMany.mockResolvedValue([
      {
        id: "reg-1",
        athleteName: "Harper Jones",
        athleteEmail: "harper@x.test",
        eventId: "evt-1",
        refundAmountCents: 10540,
        stripeRefundId: null,
        cancelRefundId: "re_1",
        refundFailedAt: NOW,
        refundFailureReason: "declined",
        event: { title: "Harbour 10K", organiser: { orgName: "Apex" } },
      },
    ]);

    const list = await getUnresolvedFailedRefunds();

    expect(mocks.registration.findMany.mock.calls[0][0].where).toEqual({
      refundFailedAt: { not: null },
      refundFailureResolvedAt: null,
    });
    expect(list).toEqual([
      {
        registrationId: "reg-1",
        athleteName: "Harper Jones",
        athleteEmail: "harper@x.test",
        eventId: "evt-1",
        eventTitle: "Harbour 10K",
        organiserName: "Apex",
        refundId: "re_1",
        refundCents: 10540,
        failedAt: NOW.toISOString(),
        reason: "the card issuer declined it",
      },
    ]);
  });

  it("resolves an open failure once", async () => {
    expect(await resolveFailedRefund("reg-1", NOW)).toBe(true);
    expect(mocks.registration.updateMany).toHaveBeenCalledWith({
      where: { id: "reg-1", refundFailedAt: { not: null }, refundFailureResolvedAt: null },
      data: { refundFailureResolvedAt: NOW },
    });
    mocks.registration.updateMany.mockResolvedValue({ count: 0 });
    expect(await resolveFailedRefund("reg-1", NOW)).toBe(false);
  });
});
