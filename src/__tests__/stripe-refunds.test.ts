import { describe, it, expect } from "vitest";
import {
  entryRefundAmountCents,
  entryPaidCents,
  isOutsidePolicyRefund,
  buildRefundParams,
  REFUND_APPLICATION_FEE,
  entryCancellationOwedCents,
} from "@/lib/stripe-refunds";


const athletePays = {
  amountCents: 10000,
  platformFeeCents: 540,
  feeStructure: "athlete",
  refundAmountCents: null as number | null,
};

describe("entryPaidCents", () => {
  it("includes the booking fee when the athlete was charged it on top", () => {
    expect(entryPaidCents(athletePays)).toBe(10540);
  });

  it("excludes the booking fee when the organiser absorbed it", () => {
    expect(entryPaidCents({ ...athletePays, feeStructure: "organiser" })).toBe(10000);
  });

  it("treats an unrecognised fee structure as organiser-absorbed, never over-refunding", () => {
    expect(entryPaidCents({ ...athletePays, feeStructure: "" })).toBe(10000);
  });

  it("is unaffected by the Stripe fee the organiser absorbed", () => {
    const withStripeFee = { ...athletePays, stripeFeeCents: 214 };
    expect(entryPaidCents(withStripeFee)).toBe(10540);
    expect(entryRefundAmountCents(withStripeFee)).toBe(entryRefundAmountCents(athletePays));
  });
});

describe("entryRefundAmountCents", () => {
  it("is never undefined, whatever the snapshot holds", () => {
    for (const snapshot of [null, 0, 1, 5000, 10540, 999999]) {
      const result = entryRefundAmountCents({ ...athletePays, refundAmountCents: snapshot });
      expect(result).toBeTypeOf("number");
      expect(Number.isFinite(result)).toBe(true);
      expect(result).toBeGreaterThanOrEqual(0);
    }
  });

  it("honours a partial snapshot", () => {
    expect(entryRefundAmountCents({ ...athletePays, refundAmountCents: 5270 })).toBe(5270);
  });

  it("falls back to what this entry paid, not to the whole charge", () => {
    expect(entryRefundAmountCents(athletePays)).toBe(10540);
    expect(entryRefundAmountCents(athletePays)).toBe(entryPaidCents(athletePays));
  });

  it("never returns more than this entry paid", () => {
    expect(entryRefundAmountCents({ ...athletePays, refundAmountCents: 999999 })).toBe(10540);
  });

  it("clamps an organiser-pays entry to the ticket price the athlete actually paid", () => {
    expect(
      entryRefundAmountCents({
        ...athletePays,
        feeStructure: "organiser",
        refundAmountCents: 10540,
      }),
    ).toBe(10000);
  });

  it("flags a zero snapshot as outside the policy rather than refunding nothing", () => {
    expect(isOutsidePolicyRefund({ ...athletePays, refundAmountCents: 0 })).toBe(true);
    expect(isOutsidePolicyRefund(athletePays)).toBe(false);
  });
});

describe("buildRefundParams", () => {
  const request = {
    chargeId: "ch_1",
    amountCents: 5000,
    idempotencyKey: "entry-refund-r1",
    hasTransfer: true,
    hasApplicationFee: true,
  };

  it("reverses the transfer on a destination charge", () => {
    const [params] = buildRefundParams(request);
    expect(params.reverse_transfer).toBe(true);
  });

  it("omits reverse_transfer on a charge with no transfer", () => {
    const [params] = buildRefundParams({ ...request, hasTransfer: false });
    expect(params).not.toHaveProperty("reverse_transfer");
  });

  it("omits refund_application_fee on a charge with no application fee", () => {
    const [params] = buildRefundParams({ ...request, hasApplicationFee: false });
    expect(params).not.toHaveProperty("refund_application_fee");
  });

  it("always sends an explicit amount, so a refund can never sweep the whole charge", () => {
    const [params] = buildRefundParams(request);
    expect(params.amount).toBe(5000);
    expect(params).toHaveProperty("amount");
  });

  it("carries the idempotency key so a retry cannot refund twice", () => {
    const [, options] = buildRefundParams(request);
    expect(options).toEqual({ idempotencyKey: "entry-refund-r1" });
  });

  it("keeps the platform fee", () => {
    const [params] = buildRefundParams(request);
    expect(REFUND_APPLICATION_FEE).toBe(false);
    expect(params.refund_application_fee).toBe(false);
  });

  it("refuses an amount that is not a positive whole number of cents", () => {
    for (const bad of [0, -1, 12.5, NaN]) {
      expect(() => buildRefundParams({ ...request, amountCents: bad })).toThrow(
        /positive whole number/,
      );
    }
  });
});

describe("refund parameters for a cancelled event", () => {
  const base = {
    chargeId: "ch_1",
    amountCents: 10540,
    idempotencyKey: "event-cancel-refund-reg-1",
    hasTransfer: true,
    hasApplicationFee: true,
  };

  it("keeps the signed-off rule by default", () => {
    const [params] = buildRefundParams(base);
    expect(params.refund_application_fee).toBe(REFUND_APPLICATION_FEE);
  });

  it("returns Startline's fee when asked, and carries metadata", () => {
    const [params] = buildRefundParams({
      ...base,
      refundApplicationFee: true,
      metadata: { registrationId: "reg-1", reason: "event_cancelled" },
    });
    expect(params).toMatchObject({
      refund_application_fee: true,
      reverse_transfer: true,
      metadata: { registrationId: "reg-1", reason: "event_cancelled" },
    });
  });

  it("still leaves the fee flag off a charge with no fee", () => {
    const [params] = buildRefundParams({ ...base, hasApplicationFee: false, refundApplicationFee: true });
    expect(params).not.toHaveProperty("refund_application_fee");
  });
});

describe("entryCancellationOwedCents", () => {
  const entry = { amountCents: 10000, platformFeeCents: 540, feeStructure: "athlete", refundAmountCents: null };

  it("owes everything paid on a live entry, whatever the policy quote", () => {
    expect(entryCancellationOwedCents({ ...entry, status: "CONFIRMED" })).toBe(10540);
    expect(entryCancellationOwedCents({ ...entry, status: "REFUND_REQUESTED", refundAmountCents: 5270 })).toBe(10540);
  });

  it("owes the remainder after a partial policy refund", () => {
    expect(entryCancellationOwedCents({ ...entry, status: "REFUNDED", refundAmountCents: 5270 })).toBe(5270);
  });

  it("owes nothing after a full refund", () => {
    expect(entryCancellationOwedCents({ ...entry, status: "REFUNDED", refundAmountCents: 10540 })).toBe(0);
  });

  it("owes the ticket price alone when the organiser absorbed the fee", () => {
    expect(entryCancellationOwedCents({ ...entry, feeStructure: "organiser", status: "CONFIRMED" })).toBe(10000);
  });
});
