import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type Stripe from "stripe";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  registration: {
    count: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    groupBy: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  user: { upsert: vi.fn(), findMany: vi.fn(async () => []) },
  organiserBlock: { findFirst: vi.fn() },
  event: { findUnique: vi.fn() },
  notification: { create: vi.fn() },
  userNotification: { create: vi.fn() },
  organiser: { updateMany: vi.fn() },
  sendEmail: vi.fn(),
  ensureCognitoUser: vi.fn(),
  refundCreate: vi.fn(),
  piRetrieve: vi.fn(),
  piCancel: vi.fn(),
  piCapture: vi.fn(),
  sendNotConfirmed: vi.fn(),
  syncChargeRefunds: vi.fn(),
  syncDispute: vi.fn(),
  handleRefundUpdated: vi.fn(),
  pendingOrder: { findUnique: vi.fn(), deleteMany: vi.fn() },
}));

const tx = {
  registration: mocks.registration,
  event: mocks.event,
  user: mocks.user,
  organiserBlock: mocks.organiserBlock,
  $executeRaw: vi.fn(async () => 0),
};

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    webhooks: { constructEvent: mocks.constructEvent },
    refunds: { create: mocks.refundCreate },
    paymentIntents: { retrieve: mocks.piRetrieve, cancel: mocks.piCancel, capture: mocks.piCapture },
  }),
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    registration: mocks.registration,
    user: mocks.user,
    organiserBlock: mocks.organiserBlock,
    event: mocks.event,
    notification: mocks.notification,
    userNotification: mocks.userNotification,
    organiser: mocks.organiser,
    pendingOrder: mocks.pendingOrder,
    $transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
  },
}));

vi.mock("@/lib/email", () => ({
  sendRegistrationConfirmationEmail: mocks.sendEmail,
  sendEntryNotConfirmedEmail: mocks.sendNotConfirmed,
}));

vi.mock("@/lib/payment-adjustments", () => ({
  syncChargeRefunds: mocks.syncChargeRefunds,
  syncDispute: mocks.syncDispute,
}));

vi.mock("@/lib/refund-failures", () => ({
  handleRefundUpdated: mocks.handleRefundUpdated,
}));

vi.mock("@/lib/athlete-accounts", () => ({
  ensureAthleteCognitoUser: mocks.ensureCognitoUser,
}));

import { POST } from "@/app/api/stripe/webhook/route";
import {
  parseParticipantsFromMetadata,
  assertMetadataBudget,
  STRIPE_METADATA_MAX_KEYS,
} from "@/lib/stripe-webhook";

const metadata = (overrides: Record<string, string>): Stripe.Metadata => ({
  eventId: "seed-event-001",
  organiserId: "org-1",
  waveLabel: "General",
  userName: "Jordan Clarke",
  userEmail: "jordan@example.com",
  feeStructure: "athlete",
  ...overrides,
});

function signedEvent(
  object: Record<string, unknown>,
  type = "payment_intent.succeeded",
  extra: Record<string, unknown> = {},
) {
  const withCurrency = type === "payment_intent.succeeded" ? { currency: "aud", ...object } : object;
  mocks.constructEvent.mockReturnValue({ type, data: { object: withCurrency }, ...extra });
}

const ONE_PARTICIPANT = {
  participantCount: "1",
  participant0: JSON.stringify({ fn: "Jordan", ln: "Clarke", em: "jordan@example.com", wav: "General" }),
};

async function post(payload: Record<string, unknown>): Promise<Response> {
  const req = new NextRequest("http://localhost/api/stripe/webhook", {
    method: "POST",
    body: JSON.stringify(payload),
    headers: { "stripe-signature": "t=1,v1=sig" },
  });
  return POST(req);
}

const approvedEvent = {
  id: "seed-event-001",
  title: "Apex Throwdown",
  status: "APPROVED",
  registrationType: "startline",
  feeStructure: "athlete",
  waves: [{ label: "General", price: "100.00" }],
  cap: null,
  eventDate: "2026-08-15",
  startTime: "07:30",
  venue: "MSAC",
  city: "Melbourne",
  state: "vic",
  organiserId: "org-1",
  organiser: { status: "APPROVED" },
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_00000000000000000000000000000000";
  mocks.user.upsert.mockResolvedValue({ id: "user-1" });
  mocks.sendEmail.mockResolvedValue(undefined);
  mocks.registration.count.mockResolvedValue(0);
  mocks.registration.findMany.mockResolvedValue([]);
  mocks.registration.findFirst.mockResolvedValue(null);
  mocks.registration.updateMany.mockResolvedValue({ count: 1 });
  mocks.registration.groupBy.mockResolvedValue([]);
  mocks.registration.createMany.mockResolvedValue({ count: 1 });
  mocks.registration.create.mockResolvedValue({});
  mocks.event.findUnique.mockResolvedValue(approvedEvent);
  mocks.notification.create.mockResolvedValue({});
  mocks.userNotification.create.mockResolvedValue({});
  mocks.refundCreate.mockResolvedValue({ id: "re_123" });
  mocks.piCancel.mockResolvedValue({ id: "pi_auth", status: "canceled" });
  mocks.piCapture.mockResolvedValue({ id: "pi_auth", status: "succeeded" });
  mocks.sendNotConfirmed.mockResolvedValue(undefined);
  mocks.organiserBlock.findFirst.mockResolvedValue(null);
  mocks.pendingOrder.findUnique.mockResolvedValue(null);
  mocks.pendingOrder.deleteMany.mockResolvedValue({ count: 1 });
});

describe("parseParticipantsFromMetadata", () => {
  it("parses the modern multi-participant format", () => {
    const meta = {
      participantCount: "2",
      participant0: JSON.stringify({ fn: "Jordan", ln: "Clarke", em: "jordan@example.com" }),
      participant1: JSON.stringify({ fn: "Sam", ln: "Reid", em: "sam@example.com" }),
    };
    const parsed = parseParticipantsFromMetadata(meta);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].fn).toBe("Jordan");
    expect(parsed[1].ln).toBe("Reid");
  });

  it("falls back to legacy single-participant fields", () => {
    const parsed = parseParticipantsFromMetadata({ firstName: "Jordan", lastName: "Clarke", userEmail: "j@example.com" });
    expect(parsed).toHaveLength(1);
    expect(parsed[0].fn).toBe("Jordan");
    expect(parsed[0].em).toBe("j@example.com");
  });

  it("returns an empty array for empty metadata", () => {
    expect(parseParticipantsFromMetadata({})).toEqual([]);
  });
});

describe("assertMetadataBudget", () => {
  it("passes a worst-case group booking", () => {
    const meta: Record<string, string> = { eventId: "e", organiserId: "o" };
    for (let i = 0; i < 10; i++) meta[`participant${i}`] = JSON.stringify({ fn: "A", ln: "B" });
    expect(Object.keys(meta).length).toBeLessThan(STRIPE_METADATA_MAX_KEYS);
    expect(() => assertMetadataBudget(meta)).not.toThrow();
  });

  it("throws before Stripe would, on too many keys", () => {
    const meta = Object.fromEntries(
      Array.from({ length: STRIPE_METADATA_MAX_KEYS + 1 }, (_, i) => [`k${i}`, "v"]),
    );
    expect(() => assertMetadataBudget(meta)).toThrow(/over Stripe's limit/);
  });

  it("throws on an over-long value", () => {
    expect(() => assertMetadataBudget({ big: "x".repeat(501) })).toThrow(/characters/);
  });
});

describe("POST /api/stripe/webhook", () => {
  it("returns 400 when the signature is invalid", async () => {
    mocks.constructEvent.mockImplementation(() => {
      throw new Error("bad signature");
    });
    const res = await post({ type: "payment_intent.succeeded" });
    expect(res.status).toBe(400);
  });

  it("returns 400 when STRIPE_WEBHOOK_SECRET is not configured", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    mocks.constructEvent.mockImplementation(() => {
      throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
    });
    const res = await post({});
    expect(res.status).toBe(400);
  });

  it("processes payment_intent.succeeded and creates registrations + notification", async () => {
    signedEvent({
      id: "pi_123",
      amount_received: 10540,
      metadata: metadata({
        participantCount: "1",
        participant0: JSON.stringify({
          fn: "Jordan", ln: "Clarke", em: "jordan@example.com", dob: "1990-01-01",
          ecn: "Sam", ecp: "0400 000 000", wav: "General",
        }),
      }),
    });
    mocks.notification.create.mockResolvedValue({});

    const res = await post({ id: "pi_123", type: "payment_intent.succeeded" });
    expect(res.status).toBe(200);

    expect(mocks.registration.createMany).toHaveBeenCalledTimes(1);
    const created = mocks.registration.createMany.mock.calls[0][0].data[0];
    expect(created).toMatchObject({
      eventId: "seed-event-001",
      organiserId: "org-1",
      athleteName: "Jordan Clarke",
      status: "CONFIRMED",
      amountCents: 10000,
      platformFeeCents: 540,
      stripeFeeCents: 0,
      stripePaymentIntentId: "pi_123",
    });
    expect(mocks.notification.create).toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("reads participants from the pending order, not the intent, and then deletes it", async () => {
    signedEvent({
      id: "pi_order",
      amount_received: 10540,
      metadata: {
        eventId: "seed-event-001",
        organiserId: "org-1",
        waveLabel: "General",
        feeStructure: "athlete",
        participantCount: "1",
        selfFlags: "1",
        orderId: "order-1",
      },
    });
    mocks.pendingOrder.findUnique.mockResolvedValue({
      eventId: "seed-event-001",
      fields: {
        ...ONE_PARTICIPANT,
        userName: "Jordan Clarke",
        userEmail: "jordan@example.com",
        userId: "user-1",
      },
    });

    const res = await post({ id: "pi_order", type: "payment_intent.succeeded" });
    expect(res.status).toBe(200);
    expect(mocks.registration.createMany.mock.calls[0][0].data[0]).toMatchObject({
      athleteName: "Jordan Clarke",
      status: "CONFIRMED",
      stripePaymentIntentId: "pi_order",
    });
    expect(mocks.pendingOrder.deleteMany).toHaveBeenCalledWith({ where: { id: "order-1" } });
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("refunds a payment whose pending order has been swept", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    signedEvent({
      id: "pi_gone",
      amount_received: 10540,
      metadata: {
        eventId: "seed-event-001",
        organiserId: "org-1",
        waveLabel: "General",
        participantCount: "1",
        orderId: "order-gone",
      },
    });
    mocks.pendingOrder.findUnique.mockResolvedValue(null);

    const res = await post({ id: "pi_gone", type: "payment_intent.succeeded" });
    expect(res.status).toBe(200);
    expect(mocks.refundCreate).toHaveBeenCalled();
    const written = mocks.registration.createMany.mock.calls[0][0].data;
    expect(written.every((row: { status: string }) => row.status === "CANCELLED")).toBe(true);
  });

  it("keeps the pending order when the handler fails, for Stripe's retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    signedEvent({
      id: "pi_retry",
      amount_received: 10540,
      metadata: { eventId: "seed-event-001", organiserId: "org-1", orderId: "order-2", participantCount: "1" },
    });
    mocks.registration.findMany.mockRejectedValue(new Error("db down"));

    const res = await post({ id: "pi_retry", type: "payment_intent.succeeded" });
    expect(res.status).toBe(500);
    expect(mocks.pendingOrder.deleteMany).not.toHaveBeenCalled();
  });

  // #4: a failed attempt must never write an entry. PaymentSheet keeps the
  // intent open so the athlete can retry with another card.
  it("acknowledges a failed card attempt without writing an entry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    signedEvent(
      {
        id: "pi_declined",
        metadata: { eventId: "seed-event-001", organiserId: "org-1" },
        last_payment_error: { code: "card_declined", decline_code: "generic_decline" },
      },
      "payment_intent.payment_failed",
    );

    const res = await post({ type: "payment_intent.payment_failed" });

    expect(res.status).toBe(200);
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("PaymentIntent failed:", {
      paymentIntentId: "pi_declined",
      eventId: "seed-event-001",
      code: "card_declined",
      declineCode: "generic_decline",
    });
    warn.mockRestore();
  });

  // #470: the Stripe fee the organiser absorbs is read off the intent's own
  // application fee, never its metadata.
  it("records the Stripe fee taken in the application fee", async () => {
    signedEvent({
      id: "pi_fee",
      amount_received: 10540,
      application_fee_amount: 540 + 214,
      metadata: metadata({
        participantCount: "1",
        stripeFeeCents: "9999",
        participant0: JSON.stringify({
          fn: "Jordan", ln: "Clarke", em: "jordan@example.com", dob: "1990-01-01",
          ecn: "Sam", ecp: "0400 000 000", wav: "General",
        }),
      }),
    });
    mocks.notification.create.mockResolvedValue({});

    const res = await post({ id: "pi_fee", type: "payment_intent.succeeded" });
    expect(res.status).toBe(200);
    const created = mocks.registration.createMany.mock.calls[0][0].data[0];
    expect(created).toMatchObject({ platformFeeCents: 540, stripeFeeCents: 214 });
  });

  it("splits a group order's Stripe fee across its entries", async () => {
    const runner = (fn: string, em: string) => JSON.stringify({
      fn, ln: "Clarke", em, dob: "1990-01-01", ecn: "Sam", ecp: "0400 000 000", wav: "General",
    });
    signedEvent({
      id: "pi_group",
      amount_received: 21080,
      application_fee_amount: 1080 + 399,
      metadata: metadata({
        participantCount: "2",
        participant0: runner("Jordan", "jordan@example.com"),
        participant1: runner("Riley", "riley@example.com"),
      }),
    });
    mocks.registration.createMany.mockResolvedValue({ count: 2 });
    mocks.notification.create.mockResolvedValue({});

    const res = await post({ id: "pi_group", type: "payment_intent.succeeded" });
    expect(res.status).toBe(200);
    const rows = mocks.registration.createMany.mock.calls[0][0].data;
    expect(rows.map((r: { stripeFeeCents: number }) => r.stripeFeeCents)).toEqual([200, 199]);
  });

  it("rejects a PaymentIntent whose amount does not match DB pricing", async () => {
    signedEvent({
      id: "pi_123",
      amount_received: 100,
      metadata: metadata({
        participantCount: "1",
        participant0: JSON.stringify({ fn: "Jordan", ln: "Clarke", em: "jordan@example.com", wav: "General" }),
      }),
    });

    await post({ id: "pi_123" });
    expect(mocks.registration.createMany).toHaveBeenCalledTimes(1);
    const created = mocks.registration.createMany.mock.calls[0][0].data[0];
    expect(created.status).toBe("CANCELLED");
    expect(created.stripeRefundId).toBeNull();
    expect(mocks.registration.updateMany).toHaveBeenCalledWith({
      where: { stripePaymentIntentId: "pi_123", stripeRefundId: null },
      data: { stripeRefundId: "re_123" },
    });
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.refundCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: "pi_123" }),
      { idempotencyKey: "refused-payment-refund-pi_123" },
    );
  });

  it("rejects a team order whose members do not fill the team", async () => {
    mocks.event.findUnique.mockResolvedValue({
      ...approvedEvent,
      waves: [{ label: "Pairs", price: "100.00", teamSize: 2 }],
    });
    signedEvent({
      id: "pi_team",
      amount_received: 10540,
      metadata: metadata({
        waveLabel: "Pairs",
        teams: JSON.stringify(["Solo Act"]),
        participantCount: "1",
        participant0: JSON.stringify({ fn: "Jordan", ln: "Clarke", em: "jordan@example.com", wav: "Pairs", tm: 0 }),
      }),
    });

    await post({ id: "pi_team" });
    const created = mocks.registration.createMany.mock.calls[0][0].data[0];
    expect(created.status).toBe("CANCELLED");
    expect(mocks.notification.create).not.toHaveBeenCalled();
  });

  it("rejects a PaymentIntent referencing an unknown or mismatched event", async () => {
    mocks.event.findUnique.mockResolvedValue(null);
    signedEvent({
      id: "pi_123",
      amount_received: 10540,
      metadata: metadata({
        participantCount: "1",
        participant0: JSON.stringify({ fn: "Jordan", ln: "Clarke", em: "jordan@example.com", wav: "General" }),
      }),
    });

    await post({ id: "pi_123" });
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
  });

  it("refuses to confirm past the event capacity", async () => {
    mocks.event.findUnique.mockResolvedValue({
      ...approvedEvent,
      cap: 1,
      waves: [{ label: "General", price: "100.00", qty: 1 }],
    });
    mocks.registration.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
    mocks.registration.groupBy.mockResolvedValue([{ waveLabel: "General", _count: { _all: 1 } }]);
    signedEvent({
      id: "pi_123",
      amount_received: 10540,
      metadata: metadata({
        participantCount: "1",
        participant0: JSON.stringify({ fn: "Jordan", ln: "Clarke", em: "jordan@example.com", wav: "General" }),
      }),
    });

    await post({ id: "pi_123" });
    expect(mocks.registration.createMany).toHaveBeenCalledTimes(1);
    const created = mocks.registration.createMany.mock.calls[0][0].data[0];
    expect(created.status).toBe("CANCELLED");
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
  });

  it("is idempotent — skips a PaymentIntent that was already processed", async () => {
    signedEvent({ id: "pi_123", metadata: metadata({}) });
    mocks.registration.findMany.mockResolvedValue([{ status: "CONFIRMED", stripeRefundId: "re_old" }]);

    await post({ id: "pi_123" });
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("creates a CANCELLED registration when participant metadata is missing", async () => {
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: { eventId: "seed-event-001", organiserId: "org-1" } });

    await post({ id: "pi_123" });
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registration.createMany).toHaveBeenCalledTimes(1);
    const created = mocks.registration.createMany.mock.calls[0][0].data[0];
    expect(created.status).toBe("CANCELLED");
  });

  it("stores the waiver as accepted only when the PaymentIntent recorded it", async () => {
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) });
    await post({ id: "pi_123" });
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].waiverAccepted).toBe(false);

    mocks.registration.createMany.mockClear();
    signedEvent({
      id: "pi_124",
      amount_received: 10540,
      metadata: metadata({ ...ONE_PARTICIPANT, termsAcceptedAt: "2026-11-14T00:00:00.000Z" }),
    });
    await post({ id: "pi_124" });
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].waiverAccepted).toBe(true);
  });

  it("skips announcing when another delivery recorded the payment under the lock", async () => {
    mocks.registration.count.mockResolvedValueOnce(1);
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) });

    const res = await post({ id: "pi_123" });
    expect(res.status).toBe(200);
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("refunds and records nothing new when the organisation is suspended", async () => {
    mocks.event.findUnique.mockResolvedValue({ ...approvedEvent, organiser: { status: "SUSPENDED" } });
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) });

    await post({ id: "pi_123" });
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].status).toBe("CANCELLED");
  });

  it("refunds a payment from someone the organisation has blocked", async () => {
    mocks.organiserBlock.findFirst.mockResolvedValue({ id: "blk-1", email: "jordan@example.com" });
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata({ ...ONE_PARTICIPANT, userId: "user-7" }) });

    await post({ id: "pi_123" });

    const where = mocks.organiserBlock.findFirst.mock.calls[0][0].where;
    expect(where.organiserId).toBe("org-1");
    expect(where.OR).toEqual([
      { userId: { in: ["user-7"] } },
      { email: { in: ["jordan@example.com"] } },
    ]);
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].status).toBe("CANCELLED");
    expect(mocks.notification.create).not.toHaveBeenCalled();
  });

  it("refunds a payment for a cancelled event in full, booking fee included", async () => {
    mocks.event.findUnique.mockResolvedValue({ ...approvedEvent, status: "CANCELLED" });
    mocks.registration.findFirst.mockResolvedValue({ event: { status: "CANCELLED" } });
    signedEvent({
      id: "pi_123",
      amount_received: 10540,
      application_fee_amount: 540,
      transfer_data: { destination: "acct_org" },
      metadata: metadata(ONE_PARTICIPANT),
    });

    await post({ id: "pi_123" });
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    const [params] = mocks.refundCreate.mock.calls[0];
    expect(params).not.toHaveProperty("amount");
    expect(params).toMatchObject({ reverse_transfer: true, refund_application_fee: true });
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].status).toBe("CANCELLED");
  });

  it("keeps the fee rule unchanged when a refusal is not a cancellation", async () => {
    mocks.event.findUnique.mockResolvedValue({ ...approvedEvent, organiser: { status: "SUSPENDED" } });
    mocks.registration.findFirst.mockResolvedValue({ event: { status: "APPROVED" } });
    signedEvent({
      id: "pi_123",
      amount_received: 10540,
      application_fee_amount: 540,
      metadata: metadata(ONE_PARTICIPANT),
    });

    await post({ id: "pi_123" });
    const [params] = mocks.refundCreate.mock.calls[0];
    expect(params).not.toHaveProperty("refund_application_fee");
  });

  it("refunds a payment in an unexpected currency", async () => {
    signedEvent({ id: "pi_123", amount_received: 10540, currency: "usd", metadata: metadata(ONE_PARTICIPANT) });

    await post({ id: "pi_123" });
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].status).toBe("CANCELLED");
  });

  it("reverses the organiser's transfer when refunding a Connect charge", async () => {
    mocks.event.findUnique.mockResolvedValue(null);
    signedEvent({
      id: "pi_123",
      amount_received: 10540,
      transfer_data: { destination: "acct_org" },
      metadata: metadata(ONE_PARTICIPANT),
    });

    await post({ id: "pi_123" });
    expect(mocks.refundCreate.mock.calls[0][0]).toMatchObject({ payment_intent: "pi_123", reverse_transfer: true });
  });

  it("fails the delivery and records nothing when the refund fails, so Stripe retries", async () => {
    mocks.event.findUnique.mockResolvedValue({ ...approvedEvent, status: "REJECTED" });
    mocks.refundCreate.mockRejectedValue(new Error("stripe down"));
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) });

    const res = await post({ id: "pi_123" });
    expect(res.status).toBe(500);
    expect(mocks.registration.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.registration.createMany.mock.calls[0][0].data[0].stripeRefundId).toBeNull();
    expect(mocks.registration.updateMany).not.toHaveBeenCalled();
  });

  it("does not refund a payment another delivery already confirmed", async () => {
    mocks.event.findUnique.mockResolvedValue({ ...approvedEvent, status: "REJECTED" });
    mocks.registration.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ status: "CONFIRMED", stripeRefundId: null }]);
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) });

    const res = await post({ id: "pi_123" });
    expect(res.status).toBe(200);
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
  });

  it("finishes a claimed refund that the previous delivery did not complete", async () => {
    mocks.registration.findMany.mockResolvedValue([{ status: "CANCELLED", stripeRefundId: null }]);
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) });

    const res = await post({ id: "pi_123" });
    expect(res.status).toBe(200);
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
    expect(mocks.registration.updateMany).toHaveBeenCalledWith({
      where: { stripePaymentIntentId: "pi_123", stripeRefundId: null },
      data: { stripeRefundId: "re_123" },
    });
  });

  it("ignores events from a connected account", async () => {
    signedEvent({ id: "pi_123", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) }, "payment_intent.succeeded", { account: "acct_org" });

    const res = await post({ id: "pi_123" });
    expect(res.status).toBe(200);
    expect(mocks.registration.count).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("marks stripeOnboardingComplete when a connected account's account.updated enables charges and payouts", async () => {
    signedEvent({ id: "acct_123", charges_enabled: true, payouts_enabled: true }, "account.updated", { account: "acct_123" });
    mocks.organiser.updateMany.mockResolvedValue({ count: 1 });

    const res = await post({ id: "acct_123" });
    expect(res.status).toBe(200);
    expect(mocks.organiser.updateMany).toHaveBeenCalledWith({
      where: { stripeAccountId: "acct_123", stripeOnboardingComplete: false },
      data: { stripeOnboardingComplete: true },
    });
  });

  it("still handles an account.updated without event.account", async () => {
    signedEvent({ id: "acct_123", charges_enabled: true, payouts_enabled: true }, "account.updated");
    mocks.organiser.updateMany.mockResolvedValue({ count: 1 });

    await post({ id: "acct_123" });
    expect(mocks.organiser.updateMany).toHaveBeenCalledTimes(1);
  });

  it("ignores an account.updated whose account does not match the sender", async () => {
    signedEvent({ id: "acct_other", charges_enabled: true, payouts_enabled: true }, "account.updated", { account: "acct_123" });

    const res = await post({ id: "acct_other" });
    expect(res.status).toBe(200);
    expect(mocks.organiser.updateMany).not.toHaveBeenCalled();
  });

  describe("Connect endpoint secret", () => {
    const PLATFORM = "whsec_test_00000000000000000000000000000000";
    const CONNECT = "whsec_connect_000000000000000000000000000";

    const signedWith = (secret: string, event: Record<string, unknown>) =>
      mocks.constructEvent.mockImplementation((_b: string, _s: string, used: string) => {
        if (used !== secret) throw new Error("bad signature");
        return event;
      });

    beforeEach(() => {
      process.env.STRIPE_CONNECT_WEBHOOK_SECRET = CONNECT;
    });
    afterEach(() => {
      delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    });

    it("accepts a connected account's account.updated signed by the Connect endpoint", async () => {
      signedWith(CONNECT, {
        type: "account.updated",
        account: "acct_123",
        data: { object: { id: "acct_123", charges_enabled: true, payouts_enabled: true } },
      });
      mocks.organiser.updateMany.mockResolvedValue({ count: 1 });

      const res = await post({ id: "acct_123" });
      expect(res.status).toBe(200);
      expect(mocks.organiser.updateMany).toHaveBeenCalledTimes(1);
    });

    it("refuses a platform event signed with the Connect secret", async () => {
      signedWith(CONNECT, {
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_123", currency: "aud", amount_received: 10540, metadata: metadata(ONE_PARTICIPANT) } },
      });

      const res = await post({ id: "pi_123" });
      expect(res.status).toBe(400);
      expect(mocks.registration.createMany).not.toHaveBeenCalled();
    });

    it("still verifies platform events with the platform secret", async () => {
      signedWith(PLATFORM, { type: "customer.created", data: { object: { id: "cus_1" } } });

      const res = await post({ id: "cus_1" });
      expect(res.status).toBe(200);
    });

    it("rejects a delivery neither secret signed", async () => {
      signedWith("whsec_someone_else", { type: "account.updated", account: "acct_123", data: { object: { id: "acct_123" } } });

      const res = await post({ id: "acct_123" });
      expect(res.status).toBe(400);
      expect(mocks.organiser.updateMany).not.toHaveBeenCalled();
    });
  });

  it("does not update the organiser when payouts are disabled", async () => {
    signedEvent({ id: "acct_123", charges_enabled: true, payouts_enabled: false }, "account.updated", { account: "acct_123" });

    await post({ id: "acct_123" });
    expect(mocks.organiser.updateMany).not.toHaveBeenCalled();
  });

  it("acknowledges unhandled event types", async () => {
    signedEvent({ id: "evt_1" }, "customer.created");
    const res = await post({ id: "evt_1" });
    expect(res.status).toBe(200);
    expect(mocks.registration.create).not.toHaveBeenCalled();
  });

  it("hands a refund made in Stripe to the payment adjustment sync (#550)", async () => {
    signedEvent({ id: "ch_1" }, "charge.refunded");
    const res = await post({ id: "evt_1" });
    expect(res.status).toBe(200);
    expect(mocks.syncChargeRefunds).toHaveBeenCalledWith({ id: "ch_1" });
  });

  it.each(["charge.dispute.created", "charge.dispute.closed"])("hands %s to the dispute sync", async (type) => {
    signedEvent({ id: "du_1" }, type);
    const res = await post({ id: "evt_1" });
    expect(res.status).toBe(200);
    expect(mocks.syncDispute).toHaveBeenCalledWith({ id: "du_1" });
  });

  it("hands a refund's status change to the failed refund handler (#636)", async () => {
    signedEvent({ id: "re_1", status: "failed" }, "charge.refund.updated");
    const res = await post({ id: "evt_1" });
    expect(res.status).toBe(200);
    expect(mocks.handleRefundUpdated).toHaveBeenCalledWith({ id: "re_1", status: "failed" });
  });

  it("fails the delivery so Stripe retries when the sync throws", async () => {
    mocks.syncChargeRefunds.mockRejectedValueOnce(new Error("db down"));
    signedEvent({ id: "ch_1" }, "charge.refunded");
    const res = await post({ id: "evt_1" });
    expect(res.status).toBe(500);
  });
});

describe("authorise, then capture (#569)", () => {
  const authorised = (overrides: Record<string, unknown> = {}) => ({
    id: "pi_auth",
    status: "requires_capture",
    amount: 10540,
    amount_capturable: 10540,
    amount_received: 0,
    currency: "aud",
    metadata: metadata(ONE_PARTICIPANT),
    ...overrides,
  });

  const soldOut = () => {
    mocks.event.findUnique.mockResolvedValue({
      ...approvedEvent,
      cap: 1,
      waves: [{ label: "General", price: "100.00", qty: 1 }],
    });
    mocks.registration.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    mocks.registration.groupBy.mockResolvedValue([{ waveLabel: "General", _count: { _all: 1 } }]);
  };

  it("saves the entry, then captures the card before the transaction commits", async () => {
    signedEvent(authorised(), "payment_intent.amount_capturable_updated");

    const res = await post({ type: "payment_intent.amount_capturable_updated" });
    expect(res.status).toBe(200);

    expect(mocks.registration.createMany.mock.calls[0][0].data[0]).toMatchObject({
      status: "CONFIRMED",
      amountCents: 10000,
      stripePaymentIntentId: "pi_auth",
    });
    expect(mocks.piCapture).toHaveBeenCalledWith(
      "pi_auth",
      {},
      expect.objectContaining({ idempotencyKey: "capture-order-pi_auth", maxNetworkRetries: 0 }),
    );
    expect(mocks.piCapture.mock.invocationCallOrder[0])
      .toBeGreaterThan(mocks.registration.createMany.mock.invocationCallOrder[0]);
    expect(mocks.notification.create).toHaveBeenCalled();
    expect(mocks.piCancel).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("releases the hold instead of charging when the event sold out mid-checkout", async () => {
    soldOut();
    mocks.piRetrieve.mockResolvedValue(authorised());
    signedEvent(authorised(), "payment_intent.amount_capturable_updated");

    const res = await post({ type: "payment_intent.amount_capturable_updated" });
    expect(res.status).toBe(200);

    expect(mocks.registration.createMany.mock.calls[0][0].data[0].status).toBe("CANCELLED");
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_auth");
    expect(mocks.piCapture).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(
      "jordan@example.com",
      expect.objectContaining({ reason: "This event is sold out.", charged: false, amountCents: 10540 }),
    );
  });

  it("fails the delivery and announces nothing when the capture fails, so Stripe retries", async () => {
    mocks.piCapture.mockRejectedValue(new Error("Stripe timed out"));
    signedEvent(authorised(), "payment_intent.amount_capturable_updated");

    const res = await post({ type: "payment_intent.amount_capturable_updated" });
    expect(res.status).toBe(500);
    expect(mocks.notification.create).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.piCancel).not.toHaveBeenCalled();
  });

  it("checks the authorised amount, since nothing has been received yet", async () => {
    mocks.piRetrieve.mockResolvedValue(authorised({ amount_capturable: 999 }));
    signedEvent(authorised({ amount_capturable: 999 }), "payment_intent.amount_capturable_updated");

    await post({ type: "payment_intent.amount_capturable_updated" });
    expect(mocks.piCapture).not.toHaveBeenCalled();
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_auth");
    expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(
      "jordan@example.com",
      expect.objectContaining({ charged: false }),
    );
  });

  it("does nothing on a redelivery after the hold was already released", async () => {
    mocks.registration.findMany.mockResolvedValue([{ status: "CANCELLED", stripeRefundId: null }]);
    mocks.piRetrieve.mockResolvedValue(authorised({ status: "canceled", amount_capturable: 0 }));
    signedEvent(authorised(), "payment_intent.amount_capturable_updated");

    const res = await post({ type: "payment_intent.amount_capturable_updated" });
    expect(res.status).toBe(200);
    expect(mocks.piCancel).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    expect(mocks.sendNotConfirmed).not.toHaveBeenCalled();
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
  });

  it("does not confirm again when payment_intent.succeeded follows our capture", async () => {
    mocks.registration.findMany.mockResolvedValue([{ status: "CONFIRMED", stripeRefundId: null }]);
    signedEvent(authorised({ status: "succeeded", amount_capturable: 0, amount_received: 10540 }));

    const res = await post({ type: "payment_intent.succeeded" });
    expect(res.status).toBe(200);
    expect(mocks.registration.createMany).not.toHaveBeenCalled();
    expect(mocks.piCapture).not.toHaveBeenCalled();
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("refunds instead when the card turns out to have been captured already", async () => {
    soldOut();
    mocks.piRetrieve.mockResolvedValue(authorised({ status: "succeeded", amount_capturable: 0, amount_received: 10540 }));
    signedEvent(authorised(), "payment_intent.amount_capturable_updated");

    await post({ type: "payment_intent.amount_capturable_updated" });
    expect(mocks.piCancel).not.toHaveBeenCalled();
    expect(mocks.refundCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(
      "jordan@example.com",
      expect.objectContaining({ charged: true }),
    );
  });

  it("emails the athlete once, not on a retry that finishes an earlier claim", async () => {
    mocks.registration.findMany.mockResolvedValue([{ status: "CANCELLED", stripeRefundId: null }]);
    mocks.piRetrieve.mockResolvedValue(authorised());
    signedEvent(authorised(), "payment_intent.amount_capturable_updated");

    await post({ type: "payment_intent.amount_capturable_updated" });
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_auth");
    expect(mocks.sendNotConfirmed).not.toHaveBeenCalled();
  });

  describe("a capture refused because the hold is gone (#638)", () => {
    const releasedError = () => Object.assign(
      new Error("This PaymentIntent's amount could not be captured because it has a status of canceled."),
      { type: "StripeInvalidRequestError", code: "payment_intent_unexpected_state" },
    );

    it("records a refusal and tells the athlete they were not charged, instead of failing for a retry", async () => {
      mocks.piCapture.mockRejectedValue(releasedError());
      mocks.piRetrieve.mockResolvedValue(authorised({ status: "canceled", amount_capturable: 0 }));
      signedEvent(authorised(), "payment_intent.amount_capturable_updated");

      const res = await post({ type: "payment_intent.amount_capturable_updated" });
      expect(res.status).toBe(200);

      const written = mocks.registration.createMany.mock.calls.map(([args]) => args.data[0].status);
      expect(written).toEqual(["CONFIRMED", "CANCELLED"]);
      expect(mocks.piCancel).not.toHaveBeenCalled();
      expect(mocks.refundCreate).not.toHaveBeenCalled();
      expect(mocks.notification.create).not.toHaveBeenCalled();
      expect(mocks.sendNotConfirmed).toHaveBeenCalledTimes(1);
      expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(
        "jordan@example.com",
        expect.objectContaining({ charged: false, reason: expect.stringMatching(/hold on your card was released/i) }),
      );
    });

    it("trusts the intent Stripe returns with the error without asking again", async () => {
      mocks.piCapture.mockRejectedValue(Object.assign(releasedError(), { payment_intent: { status: "canceled" } }));
      mocks.piRetrieve.mockResolvedValue(authorised({ status: "canceled", amount_capturable: 0 }));
      signedEvent(authorised(), "payment_intent.amount_capturable_updated");

      expect((await post({ type: "payment_intent.amount_capturable_updated" })).status).toBe(200);
      expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ charged: false }));
    });

    it("still fails for a retry when the intent was refused for another reason", async () => {
      mocks.piCapture.mockRejectedValue(releasedError());
      mocks.piRetrieve.mockResolvedValue(authorised());
      signedEvent(authorised(), "payment_intent.amount_capturable_updated");

      expect((await post({ type: "payment_intent.amount_capturable_updated" })).status).toBe(500);
      expect(mocks.sendNotConfirmed).not.toHaveBeenCalled();
    });
  });

  it("emails the address held in the pending order, which Stripe never sees", async () => {
    soldOut();
    const onStripe = { eventId: "seed-event-001", organiserId: "org-1", waveLabel: "General", orderId: "order-1" };
    mocks.pendingOrder.findUnique.mockResolvedValue({
      eventId: "seed-event-001",
      fields: { ...ONE_PARTICIPANT, userName: "Jordan Clarke", userEmail: "jordan@example.com" },
    });
    mocks.piRetrieve.mockResolvedValue(authorised({ metadata: onStripe }));
    signedEvent(authorised({ metadata: onStripe }), "payment_intent.amount_capturable_updated");

    expect((await post({ type: "payment_intent.amount_capturable_updated" })).status).toBe(200);
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_auth");
    expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(
      "jordan@example.com",
      expect.objectContaining({ athleteName: "Jordan Clarke", charged: false }),
    );
    expect(mocks.pendingOrder.deleteMany).toHaveBeenCalledWith({ where: { id: "order-1" } });
  });

  it("keeps the pending order for the retry when the capture fails", async () => {
    mocks.piCapture.mockRejectedValue(new Error("Stripe timed out"));
    signedEvent(
      authorised({ metadata: metadata({ ...ONE_PARTICIPANT, orderId: "order-1" }) }),
      "payment_intent.amount_capturable_updated",
    );
    expect((await post({ type: "payment_intent.amount_capturable_updated" })).status).toBe(500);
    expect(mocks.pendingOrder.deleteMany).not.toHaveBeenCalled();
  });

  it("with one place left, confirms one of two checkouts and releases the other uncharged", async () => {
    mocks.event.findUnique.mockResolvedValue({
      ...approvedEvent,
      cap: 1,
      waves: [{ label: "General", price: "100.00", qty: 1 }],
    });
    let confirmed = 0;
    mocks.registration.count.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      "stripePaymentIntentId" in args.where ? 0 : confirmed,
    );
    mocks.registration.groupBy.mockImplementation(async () =>
      confirmed > 0 ? [{ waveLabel: "General", teamId: null, _count: { _all: confirmed } }] : [],
    );
    mocks.registration.createMany.mockImplementation(async (args: { data: { status: string }[] }) => {
      confirmed += args.data.filter((row) => row.status === "CONFIRMED").length;
      return { count: args.data.length };
    });
    mocks.piRetrieve.mockImplementation(async (id: string) => authorised({ id }));

    signedEvent(authorised({ id: "pi_a" }), "payment_intent.amount_capturable_updated");
    expect((await post({ type: "payment_intent.amount_capturable_updated" })).status).toBe(200);

    signedEvent(
      authorised({ id: "pi_b", metadata: metadata({ ...ONE_PARTICIPANT, userEmail: "sam@example.com" }) }),
      "payment_intent.amount_capturable_updated",
    );
    expect((await post({ type: "payment_intent.amount_capturable_updated" })).status).toBe(200);

    expect(confirmed).toBe(1);
    expect(mocks.piCapture).toHaveBeenCalledTimes(1);
    expect(mocks.piCapture).toHaveBeenCalledWith("pi_a", {}, expect.anything());
    expect(mocks.piCancel).toHaveBeenCalledTimes(1);
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_b");
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    expect(mocks.sendNotConfirmed).toHaveBeenCalledTimes(1);
    expect(mocks.sendNotConfirmed).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: "This event is sold out.", charged: false }),
    );
  });
});
