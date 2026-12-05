import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// /api/checkout/status (#569): what became of a paid order once the card was
// authorised, and a fallback confirm while the athlete waits.

const mocks = vi.hoisted(() => ({
  retrieve: vi.fn(),
  chargeRetrieve: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  confirmPaidOrder: vi.fn(),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    paymentIntents: { retrieve: mocks.retrieve },
    charges: { retrieve: mocks.chargeRetrieve },
  }),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => null }));
vi.mock("@/lib/prisma", () => ({
  default: { registration: { count: mocks.count, findMany: mocks.findMany } },
}));
vi.mock("@/lib/paid-order-confirm", () => ({ confirmPaidOrder: mocks.confirmPaidOrder }));

import { POST } from "@/app/api/checkout/status/route";

const SECRET = "pi_abc_secret_xyz";

const intent = (overrides: Record<string, unknown> = {}) => ({
  id: "pi_abc",
  client_secret: SECRET,
  status: "requires_capture",
  amount_received: 0,
  latest_charge: "ch_abc",
  metadata: { eventId: "evt-1" },
  ...overrides,
});

/** The authorisation's charge, created this many seconds ago. */
const authorisedSecondsAgo = (seconds: number) =>
  mocks.chargeRetrieve.mockResolvedValue({ id: "ch_abc", created: Math.floor(Date.now() / 1000) - seconds });

async function status(body: unknown = { clientSecret: SECRET }) {
  const res = await POST(new NextRequest("http://localhost/api/checkout/status", {
    method: "POST",
    body: JSON.stringify(body),
  }));
  return { res, json: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.retrieve.mockResolvedValue(intent());
  mocks.count.mockResolvedValue(0);
  mocks.findMany.mockResolvedValue([]);
  mocks.confirmPaidOrder.mockResolvedValue(null);
  // Past the webhook's head start unless a test says otherwise.
  authorisedSecondsAgo(30);
});

describe("POST /api/checkout/status", () => {
  it("refuses a secret that does not match the PaymentIntent", async () => {
    const { res } = await status({ clientSecret: "pi_abc_secret_wrong" });
    expect(res.status).toBe(400);
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
  });

  it("refuses a PaymentIntent checkout did not create", async () => {
    mocks.retrieve.mockResolvedValue(intent({ metadata: {} }));
    const { res } = await status();
    expect(res.status).toBe(400);
  });

  it("confirms an authorised order itself when the webhook has not yet", async () => {
    mocks.confirmPaidOrder.mockImplementation(async () => {
      mocks.findMany.mockResolvedValue([{ status: "CONFIRMED" }]);
      return null;
    });
    const { res, json } = await status();
    expect(res.status).toBe(200);
    expect(mocks.confirmPaidOrder).toHaveBeenCalledWith(expect.objectContaining({ id: "pi_abc" }));
    expect(json).toEqual({ state: "confirmed" });
  });

  it("does not confirm again once the order has entries", async () => {
    mocks.count.mockResolvedValue(1);
    mocks.retrieve.mockResolvedValue(intent({ status: "succeeded", amount_received: 10540 }));
    mocks.findMany.mockResolvedValue([{ status: "CONFIRMED" }]);
    const { json } = await status();
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
    expect(json).toEqual({ state: "confirmed" });
  });

  it("reports a sold-out order as not confirmed and not charged, with the reason", async () => {
    mocks.confirmPaidOrder.mockImplementation(async () => {
      mocks.findMany.mockResolvedValue([{ status: "CANCELLED" }]);
      // The hold is gone by the time the route looks again.
      mocks.retrieve.mockResolvedValue(intent({ status: "canceled" }));
      return "This event is sold out.";
    });
    const { json } = await status();
    expect(json).toEqual({ state: "not_confirmed", charged: false, message: "This event is sold out." });
  });

  it("reports a refused order the webhook already handled", async () => {
    mocks.count.mockResolvedValue(1);
    mocks.retrieve.mockResolvedValue(intent({ status: "canceled" }));
    mocks.findMany.mockResolvedValue([{ status: "CANCELLED" }]);
    const { json } = await status();
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
    expect(json).toMatchObject({ state: "not_confirmed", charged: false });
    expect(json.message).toMatch(/couldn't confirm your entry/i);
  });

  it("says charged when a refused order had already been captured", async () => {
    mocks.count.mockResolvedValue(1);
    mocks.retrieve.mockResolvedValue(intent({ status: "succeeded", amount_received: 10540 }));
    mocks.findMany.mockResolvedValue([{ status: "CANCELLED" }]);
    const { json } = await status();
    expect(json).toMatchObject({ state: "not_confirmed", charged: true });
  });

  it("is still pending while the athlete has not finished paying", async () => {
    mocks.retrieve.mockResolvedValue(intent({ status: "requires_action" }));
    const { json } = await status();
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
    expect(json).toEqual({ state: "pending" });
  });

  it("leaves a fresh authorisation to the webhook instead of confirming alongside it", async () => {
    authorisedSecondsAgo(2);
    const { json } = await status();
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
    expect(json).toEqual({ state: "pending" });
  });

  it("reports a failed 3-D Secure as not charged, without promising an email", async () => {
    mocks.retrieve.mockResolvedValue(intent({ status: "requires_payment_method", latest_charge: null }));
    const { json } = await status();
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
    expect(json).toMatchObject({ state: "not_confirmed", charged: false });
    expect(json.message).toMatch(/didn't go through/i);
    expect(json.message).not.toMatch(/emailed/i);
  });

  it("does not promise an email for a cancelled intent that has no refusal on record", async () => {
    mocks.retrieve.mockResolvedValue(intent({ status: "canceled" }));
    const { json } = await status();
    expect(json).toMatchObject({ state: "not_confirmed", charged: false });
    expect(json.message).not.toMatch(/emailed/i);
  });

  it("reports a refusal made without a claim straight away, not as pending", async () => {
    // An order for an unknown event is released without writing any rows.
    mocks.confirmPaidOrder.mockImplementation(async () => {
      mocks.retrieve.mockResolvedValue(intent({ status: "canceled" }));
      return "Something went wrong with your order. Please try again.";
    });
    const { json } = await status();
    expect(json).toEqual({
      state: "not_confirmed",
      charged: false,
      message: "Something went wrong with your order. Please try again.",
    });
  });

  it("stays pending when it cannot date the authorisation", async () => {
    mocks.chargeRetrieve.mockRejectedValue(new Error("Stripe unavailable"));
    const { res, json } = await status();
    expect(res.status).toBe(200);
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
    expect(json).toEqual({ state: "pending" });
  });

  it("stays pending, not failed, when its own confirm attempt throws", async () => {
    mocks.confirmPaidOrder.mockRejectedValue(new Error("lock timeout"));
    const { res, json } = await status();
    expect(res.status).toBe(200);
    expect(json).toEqual({ state: "pending" });
  });
});
