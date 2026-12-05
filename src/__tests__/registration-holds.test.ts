import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// #639: places held for paid checkouts on capped events.

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationCount: vi.fn(),
  registrationGroupBy: vi.fn(),
  holdFindMany: vi.fn(),
  holdFindUnique: vi.fn(),
  holdCreate: vi.fn(),
  holdUpdate: vi.fn(),
  holdDeleteMany: vi.fn(),
  pendingOrderCreate: vi.fn(),
  piCreate: vi.fn(),
  piRetrieve: vi.fn(),
  piCancel: vi.fn(),
  executeRaw: vi.fn(async (_sql: TemplateStringsArray, ..._values: unknown[]) => 0),
}));

const prismaMock = vi.hoisted(() => {
  const client = {
    event: { findUnique: mocks.eventFindUnique },
    registration: { count: mocks.registrationCount, groupBy: mocks.registrationGroupBy },
    registrationHold: {
      findMany: mocks.holdFindMany,
      findUnique: mocks.holdFindUnique,
      create: mocks.holdCreate,
      update: mocks.holdUpdate,
      deleteMany: mocks.holdDeleteMany,
    },
    organiserBlock: { findFirst: async () => null },
    user: { findMany: async () => [] },
    pendingOrder: { create: mocks.pendingOrderCreate },
    $transaction: (fn: (tx: unknown) => unknown) => fn(client),
    $executeRaw: mocks.executeRaw,
  };
  return client;
});

vi.mock("@/lib/prisma", () => ({ default: prismaMock }));
vi.mock("@/lib/turnstile", () => ({ assertTurnstile: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => null }));
vi.mock("@/lib/amplify-server", () => ({ getUserSession: async () => mocks.session() }));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    paymentIntents: { create: mocks.piCreate, retrieve: mocks.piRetrieve, cancel: mocks.piCancel },
  }),
}));

import {
  HOLD_PAYMENT_MARGIN_MS,
  HOLD_SWEEP_GRACE_MS,
  HOLD_TTL_MS,
  holdAllowsPayment,
  liveHoldsWhere,
  orderNeedsHold,
  placesTaken,
  reserveCheckoutHold,
  secondsToPay,
  sumHolds,
  sweepExpiredHolds,
  tierUnitsOf,
} from "@/lib/registration-holds";
import { formatHoldTime, holdDeadlineFrom, secondsUntil } from "@/lib/hold-time";
import { POST as checkout } from "@/app/api/checkout/route";
import { POST as release } from "@/app/api/checkout/release/route";

const NOW = new Date("2026-12-05T10:00:00Z");

const cappedEvent = (over: Record<string, unknown> = {}) => ({
  id: "evt-1",
  title: "Harbour 10K",
  status: "APPROVED",
  feeStructure: "athlete",
  registrationType: "startline",
  waves: [{ label: "General", price: "50" }],
  cap: 1,
  eventDate: "2099-12-01",
  startTime: "07:00",
  startsAtUtc: null,
  endsAtUtc: null,
  venue: "Park",
  city: "Sydney",
  state: "NSW",
  organiser: { id: "org-1", stripeAccountId: "acct_1", stripeOnboardingComplete: true },
  ...over,
});

const person = {
  firstName: "Jordan",
  lastName: "Clarke",
  dateOfBirth: "1990-01-01",
  gender: "female",
  email: "jordan@example.com",
  mobile: "0400000000",
  emergencyContactName: "Sam Reed",
  emergencyContactPhone: "0400000001",
  medicalNotes: "",
  estimatedFinish: "",
  waiverAccepted: true,
};

const post = (handler: (req: NextRequest) => Promise<Response>, path: string, body: unknown) =>
  handler(new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.session.mockReturnValue(null);
  mocks.registrationCount.mockResolvedValue(0);
  mocks.registrationGroupBy.mockResolvedValue([]);
  mocks.holdFindMany.mockResolvedValue([]);
  mocks.holdFindUnique.mockResolvedValue(null);
  mocks.holdCreate.mockImplementation(async () => ({ id: "hold-1", expiresAt: new Date(Date.now() + HOLD_TTL_MS) }));
  mocks.holdUpdate.mockResolvedValue({});
  mocks.holdDeleteMany.mockResolvedValue({ count: 1 });
  mocks.pendingOrderCreate.mockResolvedValue({ id: "order-1" });
  mocks.piCreate.mockResolvedValue({ id: "pi_1", client_secret: "pi_1_secret_abc" });
  mocks.piCancel.mockResolvedValue({ id: "pi_1", status: "canceled" });
  mocks.eventFindUnique.mockResolvedValue(cappedEvent());
});

describe("hold arithmetic", () => {
  it("adds up people and tier units across holds", () => {
    expect(sumHolds([
      { people: 2, tierUnits: { General: 2 } },
      { people: 3, tierUnits: { General: 1, Pairs: 1 } },
    ])).toEqual({ total: 5, byWave: { General: 3, Pairs: 1 } });
    expect(sumHolds([])).toEqual({ total: 0, byWave: {} });
  });

  it("drops malformed tier units rather than counting them", () => {
    expect(tierUnitsOf({ General: 2, Bad: "3", Neg: -1, Frac: 1.5 })).toEqual({ General: 2 });
    expect(tierUnitsOf(null)).toEqual({});
    expect(tierUnitsOf([1, 2])).toEqual({});
  });

  it("only capped orders need a hold", () => {
    expect(orderNeedsHold(null, [{ label: "General" }], ["General"])).toBe(false);
    expect(orderNeedsHold(10, [{ label: "General" }], ["General"])).toBe(true);
    expect(orderNeedsHold(null, [{ label: "General", qty: 5 }], ["General"])).toBe(true);
    // A capped tier the order does not use does not count.
    expect(orderNeedsHold(null, [{ label: "VIP", qty: 5 }, { label: "General" }], ["General"])).toBe(false);
  });

  it("counts holds still being set up, and leaves out only the order's own", () => {
    expect(liveHoldsWhere("evt-1", NOW, "pi_own")).toEqual({
      eventId: "evt-1",
      expiresAt: { gt: NOW },
      // A bare `not` would also drop holds whose PaymentIntent is still null.
      OR: [{ paymentIntentId: null }, { paymentIntentId: { not: "pi_own" } }],
    });
    expect(liveHoldsWhere("evt-1", NOW)).toEqual({ eventId: "evt-1", expiresAt: { gt: NOW } });
  });

  it("stops the time to pay a margin before the hold runs out", () => {
    const expiresAt = new Date(NOW.getTime() + HOLD_TTL_MS);
    expect(secondsToPay(expiresAt, NOW)).toBe((HOLD_TTL_MS - HOLD_PAYMENT_MARGIN_MS) / 1000);
    expect(secondsToPay(new Date(NOW.getTime() + HOLD_PAYMENT_MARGIN_MS), NOW)).toBe(0);
    expect(secondsToPay(new Date(NOW.getTime() - 1000), NOW)).toBe(0);
  });

  it("formats and counts down on the device's own clock", () => {
    expect(formatHoldTime(845)).toBe("14:05");
    expect(formatHoldTime(0)).toBe("0:00");
    expect(formatHoldTime(-5)).toBe("0:00");
    expect(secondsUntil(10_500, 10_000)).toBe(1);
    expect(secondsUntil(9_000, 10_000)).toBe(0);
    expect(holdDeadlineFrom(840, 1_000)).toBe(841_000);
    expect(holdDeadlineFrom(undefined, 1_000)).toBeNull();
    expect(holdDeadlineFrom(0, 1_000)).toBeNull();
  });
});

describe("placesTaken", () => {
  it("adds live holds to the entries", async () => {
    mocks.registrationCount.mockResolvedValue(4);
    mocks.registrationGroupBy.mockResolvedValue([{ waveLabel: "General", teamId: null, _count: { _all: 4 } }]);
    mocks.holdFindMany.mockResolvedValue([{ people: 2, tierUnits: { General: 2 } }]);
    const taken = await placesTaken(prismaMock as never, "evt-1", { countTotal: true, countWaves: true, now: NOW });
    expect(taken).toEqual({ total: 6, byWave: { General: 6 } });
    expect(mocks.holdFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { eventId: "evt-1", expiresAt: { gt: NOW } },
    }));
  });
});

describe("reserveCheckoutHold", () => {
  const input = { eventId: "evt-1", cap: 1, waves: [{ label: "General" }], usedLabels: ["General"], people: 1, tierUnits: { General: 1 }, now: NOW };

  it("holds the last place under the event lock", async () => {
    const result = await reserveCheckoutHold(input);
    expect(result).toEqual({ ok: true, holdId: "hold-1", expiresAt: expect.any(Date) });
    expect(mocks.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.holdFindMany.mock.invocationCallOrder[0]);
    expect(mocks.holdCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ eventId: "evt-1", people: 1, tierUnits: { General: 1 }, expiresAt: new Date(NOW.getTime() + HOLD_TTL_MS) }),
    }));
  });

  it("refuses a second athlete while the first holds the last place", async () => {
    mocks.holdFindMany.mockResolvedValue([{ people: 1, tierUnits: { General: 1 } }]);
    expect(await reserveCheckoutHold(input)).toEqual({ ok: false, error: "This event is sold out." });
    expect(mocks.holdCreate).not.toHaveBeenCalled();
  });

  it("lets them in once that hold has expired", async () => {
    // The query only returns holds that expire after now, so an expired one is
    // simply not there.
    mocks.holdFindMany.mockImplementation(async (args: { where: { expiresAt: { gt: Date } } }) =>
      args.where.expiresAt.gt.getTime() > NOW.getTime() + HOLD_TTL_MS ? [] : [{ people: 1, tierUnits: { General: 1 } }],
    );
    const later = new Date(NOW.getTime() + HOLD_TTL_MS + 1000);
    expect((await reserveCheckoutHold({ ...input, now: later })).ok).toBe(true);
  });

  it("counts a held team tier in teams", async () => {
    mocks.holdFindMany.mockResolvedValue([{ people: 2, tierUnits: { Pairs: 1 } }]);
    const pairs = { label: "Pairs", qty: 1, teamSize: 2 };
    const result = await reserveCheckoutHold({ ...input, cap: null, waves: [pairs], usedLabels: ["Pairs"], people: 2, tierUnits: { Pairs: 1 } });
    expect(result).toEqual({ ok: false, error: '"Pairs" is sold out.' });
  });
});

describe("holdAllowsPayment", () => {
  it("allows payment with no hold, or with time left on it", async () => {
    expect(await holdAllowsPayment("pi_1", NOW)).toBe(true);
    mocks.holdFindUnique.mockResolvedValue({ expiresAt: new Date(NOW.getTime() + 5 * 60 * 1000) });
    expect(await holdAllowsPayment("pi_1", NOW)).toBe(true);
  });

  it("refuses inside the margin before expiry", async () => {
    mocks.holdFindUnique.mockResolvedValue({ expiresAt: new Date(NOW.getTime() + HOLD_PAYMENT_MARGIN_MS / 2) });
    expect(await holdAllowsPayment("pi_1", NOW)).toBe(false);
  });
});

describe("sweepExpiredHolds", () => {
  it("looks only at holds past the grace period", async () => {
    mocks.holdFindMany.mockResolvedValue([]);
    await sweepExpiredHolds(NOW);
    expect(mocks.holdFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { expiresAt: { lt: new Date(NOW.getTime() - HOLD_SWEEP_GRACE_MS) } },
    }));
  });

  it("cancels an unpaid PaymentIntent and deletes the hold", async () => {
    mocks.holdFindMany.mockResolvedValue([{ id: "h1", paymentIntentId: "pi_1" }]);
    mocks.piRetrieve.mockResolvedValue({ id: "pi_1", status: "requires_payment_method" });
    expect(await sweepExpiredHolds(NOW)).toEqual({ deleted: 1, cancelled: 1, failed: 0 });
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_1");
    expect(mocks.holdDeleteMany).toHaveBeenCalledWith({ where: { id: "h1" } });
  });

  it("leaves a paid PaymentIntent to the confirm", async () => {
    mocks.holdFindMany.mockResolvedValue([{ id: "h1", paymentIntentId: "pi_1" }]);
    mocks.piRetrieve.mockResolvedValue({ id: "pi_1", status: "requires_capture" });
    expect(await sweepExpiredHolds(NOW)).toEqual({ deleted: 1, cancelled: 0, failed: 0 });
    expect(mocks.piCancel).not.toHaveBeenCalled();
  });

  it("deletes a hold whose checkout never got a PaymentIntent", async () => {
    mocks.holdFindMany.mockResolvedValue([{ id: "h1", paymentIntentId: null }]);
    expect(await sweepExpiredHolds(NOW)).toEqual({ deleted: 1, cancelled: 0, failed: 0 });
    expect(mocks.piRetrieve).not.toHaveBeenCalled();
  });

  it("keeps the hold for the next run when Stripe fails", async () => {
    mocks.holdFindMany.mockResolvedValue([{ id: "h1", paymentIntentId: "pi_1" }]);
    mocks.piRetrieve.mockRejectedValue(new Error("Stripe down"));
    expect(await sweepExpiredHolds(NOW)).toEqual({ deleted: 0, cancelled: 0, failed: 1 });
    expect(mocks.holdDeleteMany).not.toHaveBeenCalled();
  });

  it("stops calling Stripe once the run is out of time", async () => {
    mocks.holdFindMany.mockResolvedValue([{ id: "h1", paymentIntentId: "pi_1" }, { id: "h2", paymentIntentId: "pi_2" }]);
    mocks.piRetrieve.mockResolvedValue({ status: "requires_payment_method" });
    let t = 0;
    const result = await sweepExpiredHolds(NOW, { timeBudgetMs: 10, clock: () => (t += 6) });
    expect(result.deleted).toBe(1);
  });
});

describe("POST /api/checkout", () => {
  const order = { eventId: "evt-1", participants: [{ ...person, waveLabel: "General" }] };

  it("holds the place and tells the page how long it has to pay", async () => {
    const res = await post(checkout, "/api/checkout", order);
    expect(res.status).toBe(200);
    const body = await res.json();
    // Whole seconds, so a millisecond passing during the request can cost one.
    const full = (HOLD_TTL_MS - HOLD_PAYMENT_MARGIN_MS) / 1000;
    expect(body.holdSeconds).toBeGreaterThanOrEqual(full - 2);
    expect(body.holdSeconds).toBeLessThanOrEqual(full);
    expect(mocks.holdCreate).toHaveBeenCalledTimes(1);
    expect(mocks.holdUpdate).toHaveBeenCalledWith({ where: { id: "hold-1" }, data: { paymentIntentId: "pi_1" } });
    // The place is held before a card can be taken for it.
    expect(mocks.holdCreate.mock.invocationCallOrder[0]).toBeLessThan(mocks.piCreate.mock.invocationCallOrder[0]);
  });

  it("refuses to start a second checkout for a held last place", async () => {
    mocks.holdFindMany.mockResolvedValue([{ people: 1, tierUnits: { General: 1 } }]);
    const res = await post(checkout, "/api/checkout", order);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("This event is sold out.");
    expect(mocks.piCreate).not.toHaveBeenCalled();
  });

  it("gives the place straight back when Stripe fails", async () => {
    mocks.piCreate.mockRejectedValue(new Error("Stripe down"));
    const res = await post(checkout, "/api/checkout", order);
    expect(res.status).toBe(503);
    expect(mocks.holdDeleteMany).toHaveBeenCalledWith({ where: { id: "hold-1" } });
  });

  it("holds nothing and shows no countdown on an uncapped event", async () => {
    mocks.eventFindUnique.mockResolvedValue(cappedEvent({ cap: null }));
    const res = await post(checkout, "/api/checkout", order);
    expect(res.status).toBe(200);
    expect((await res.json()).holdSeconds).toBeUndefined();
    expect(mocks.holdCreate).not.toHaveBeenCalled();
  });
});

describe("POST /api/checkout/release", () => {
  const SECRET = "pi_1_secret_abc";
  const intent = (status: string) => ({ id: "pi_1", client_secret: SECRET, status, metadata: { eventId: "evt-1" } });

  it("cancels the unpaid PaymentIntent, then gives the place back", async () => {
    mocks.piRetrieve.mockResolvedValue(intent("requires_payment_method"));
    const res = await post(release, "/api/checkout/release", { clientSecret: SECRET });
    expect(res.status).toBe(200);
    expect(mocks.piCancel).toHaveBeenCalledWith("pi_1");
    expect(mocks.holdDeleteMany).toHaveBeenCalledWith({ where: { paymentIntentId: "pi_1" } });
    expect(mocks.piCancel.mock.invocationCallOrder[0]).toBeLessThan(mocks.holdDeleteMany.mock.invocationCallOrder[0]);
  });

  it("leaves a paid order to the confirm", async () => {
    mocks.piRetrieve.mockResolvedValue(intent("requires_capture"));
    const res = await post(release, "/api/checkout/release", { clientSecret: SECRET });
    expect(res.status).toBe(409);
    expect(mocks.piCancel).not.toHaveBeenCalled();
    expect(mocks.holdDeleteMany).not.toHaveBeenCalled();
  });

  it("refuses a secret that does not match", async () => {
    mocks.piRetrieve.mockResolvedValue(intent("requires_payment_method"));
    const res = await post(release, "/api/checkout/release", { clientSecret: "pi_1_secret_wrong" });
    expect(res.status).toBe(400);
    expect(mocks.piCancel).not.toHaveBeenCalled();
  });
});
