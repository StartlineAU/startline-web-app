import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// #492: a refund asked from the athlete's own entry is linked to it, takes the
// policy quote then, and holds the entry until the organiser decides.

const mocks = vi.hoisted(() => {
  const tx = {
    registration: { updateMany: vi.fn() },
    supportTicket: { create: vi.fn() },
  };
  return {
    tx,
    getUserSession: vi.fn(),
    registration: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    supportTicket: { create: vi.fn() },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    sendRefundRequestEmail: vi.fn(),
    sendRefundDecisionEmail: vi.fn(),
  };
});

vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/turnstile", () => ({ assertTurnstile: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/amplify-server", () => ({ getUserSession: mocks.getUserSession }));
vi.mock("@/lib/admin-notification-recipients", () => ({
  listAdminReviewRecipients: vi.fn().mockResolvedValue(["admin@startline.test"]),
}));
vi.mock("@/lib/email", () => ({
  sendRefundRequestEmail: mocks.sendRefundRequestEmail,
  sendRefundDecisionEmail: mocks.sendRefundDecisionEmail,
}));
vi.mock("@/lib/prisma", () => ({
  default: {
    registration: mocks.registration,
    event: mocks.event,
    supportTicket: mocks.supportTicket,
    $transaction: mocks.$transaction,
  },
}));

import { POST } from "@/app/api/support/route";
import { signEntryRefund } from "@/lib/entry-claim-token";

const REG = "0b5b8f4e-3a3c-4c55-9d2a-3f6f2b0d1a11";
// Far enough out that the 24-hour cutoff never applies.
const EVENT_DATE = "2099-06-01";

const body = (over: Record<string, unknown> = {}) => ({
  name: "Harper Jones",
  email: "harper@startline.test",
  requestType: "refund",
  registrationId: REG,
  reason: "Can't make it.",
  ...over,
});

const post = (data: unknown) =>
  POST(new NextRequest("http://localhost/api/support", {
    method: "POST",
    body: JSON.stringify(data),
    headers: { "Content-Type": "application/json" },
  }));

const ownEntry = (over: Record<string, unknown> = {}) => ({
  id: REG,
  eventId: "evt-1",
  status: "CONFIRMED",
  userId: "user-1",
  athleteEmail: "harper@startline.test",
  athleteName: "Harper Jones",
  amountCents: 5000,
  platformFeeCents: 300,
  feeStructure: "athlete",
  // Sold under: half back two weeks out.
  soldRefundTiers: [{ daysBefore: 14, percent: 50 }],
  stripePaymentIntentId: "pi_1",
  // Every field both loaders read: the route's own and the refund link's.
  event: {
    id: "evt-1", title: "Harbour 10K", city: "Sydney", state: "NSW",
    refundTiers: [{ daysBefore: 30, percent: 100 }], status: "APPROVED", eventDate: EVENT_DATE, endDate: null,
  },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUserSession.mockResolvedValue({ sub: "user-1", email: "harper@startline.test" });
  mocks.registration.findUnique.mockResolvedValue(ownEntry());
  mocks.event.findUnique.mockResolvedValue({
    id: "evt-1",
    title: "Harbour 10K",
    eventDate: EVENT_DATE,
    startsAtUtc: new Date(`${EVENT_DATE}T00:00:00Z`),
    organiserId: "org-1",
    status: "APPROVED",
    organiser: { email: "owner@apex.test", contactEmail: null, notifyManagers: false, orgName: "Apex", members: [] },
  });
  mocks.tx.registration.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.supportTicket.create.mockResolvedValue({ id: "ticket-1", createdAt: new Date() });
  mocks.supportTicket.create.mockResolvedValue({ id: "ticket-2", createdAt: new Date() });
  mocks.sendRefundRequestEmail.mockResolvedValue(undefined);
  mocks.sendRefundDecisionEmail.mockResolvedValue(undefined);
});

describe("POST /api/support with an entry", () => {
  it("refuses an entry that was paid, but not through Stripe", async () => {
    mocks.registration.findUnique.mockResolvedValue(ownEntry({ stripePaymentIntentId: null }));
    const res = await post(body());
    expect(res.status).toBe(409);
    expect(mocks.tx.registration.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.supportTicket.create).not.toHaveBeenCalled();
  });

  it("links the ticket to the entry, takes the quote from the policy it was sold under, and holds the entry", async () => {
    const res = await post(body());
    expect(res.status).toBe(200);

    expect(mocks.tx.registration.updateMany).toHaveBeenCalledWith({
      where: { id: REG, status: "CONFIRMED" },
      data: expect.objectContaining({
        status: "REFUND_REQUESTED",
        refundPercent: 50,
        // Half the ticket price; the booking fee is not refunded.
        refundAmountCents: 2500,
        refundOutsidePolicy: false,
      }),
    });
    expect(mocks.tx.supportTicket.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        registrationId: REG,
        eventId: "evt-1",
        organiserId: "org-1",
        policyRefundPercent: 50,
        policyRefundCents: 2500,
      }),
      select: { id: true, createdAt: true },
    });
    // The organisation hears about it, and so does the athlete.
    expect(mocks.sendRefundRequestEmail).toHaveBeenCalledWith("owner@apex.test", expect.objectContaining({ audience: "organiser" }));
    expect(mocks.sendRefundDecisionEmail).toHaveBeenCalledWith(
      "harper@startline.test",
      expect.objectContaining({ outcome: "requested", amountCents: 2500, organiserName: "Apex" }),
    );
  });

  it("takes the event's policy when the entry has none frozen", async () => {
    mocks.registration.findUnique.mockResolvedValue(ownEntry({ soldRefundTiers: null }));
    await post(body());
    expect(mocks.tx.registration.updateMany.mock.calls[0][0].data).toMatchObject({
      refundPercent: 100,
      refundAmountCents: 5000,
    });
  });

  it("needs the athlete signed in", async () => {
    mocks.getUserSession.mockResolvedValue(null);
    expect((await post(body())).status).toBe(401);
    expect(mocks.$transaction).not.toHaveBeenCalled();
  });

  it("refuses an entry the caller neither raced nor paid for", async () => {
    mocks.registration.findUnique.mockResolvedValue(ownEntry({ userId: "user-2", athleteEmail: "sam@startline.test" }));
    expect((await post(body())).status).toBe(403);
    expect(mocks.$transaction).not.toHaveBeenCalled();
  });

  it("lets the buyer ask for a place they paid for on a group ticket", async () => {
    mocks.registration.findUnique.mockResolvedValue(
      ownEntry({ userId: "user-1", athleteUserId: null, athleteEmail: "sam@startline.test" }),
    );
    expect((await post(body())).status).toBe(200);
    expect(mocks.$transaction).toHaveBeenCalled();
  });

  it("refuses a second request on the same entry", async () => {
    mocks.registration.findUnique.mockResolvedValue(ownEntry({ status: "REFUND_REQUESTED" }));
    const res = await post(body());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already asked/);
  });

  it("sends a free entry to withdraw instead", async () => {
    mocks.registration.findUnique.mockResolvedValue(ownEntry({ amountCents: 0, platformFeeCents: 0 }));
    expect((await post(body())).status).toBe(409);
  });

  it("loses a race on the entry cleanly, with no ticket", async () => {
    mocks.tx.registration.updateMany.mockResolvedValue({ count: 0 });
    expect((await post(body())).status).toBe(409);
    expect(mocks.tx.supportTicket.create).not.toHaveBeenCalled();
  });

  it("refuses a refund request that names no entry", async () => {
    const res = await post(body({ registrationId: undefined, eventName: "Harbour 10K" }));
    expect(res.status).toBe(400);
    expect(mocks.supportTicket.create).not.toHaveBeenCalled();
  });

  it("refuses an entry whose event has finished, before any ticket", async () => {
    mocks.registration.findUnique.mockResolvedValue(
      ownEntry({ event: { ...ownEntry().event, eventDate: "2000-01-01", endDate: null } }),
    );
    const res = await post(body());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/finished/);
    expect(mocks.$transaction).not.toHaveBeenCalled();
  });

  it("counts a multi-day event as finished only after its last day", async () => {
    mocks.registration.findUnique.mockResolvedValue(
      ownEntry({ event: { ...ownEntry().event, eventDate: "2000-01-01", endDate: EVENT_DATE } }),
    );
    expect((await post(body())).status).toBe(200);
  });
});

describe("POST /api/support with a confirmation email's refund link", () => {
  const ALT = "harper.alt@startline.test";
  // Entered under an address the athlete does not sign in with.
  const linkedEntry = (over: Record<string, unknown> = {}) =>
    ownEntry({ userId: "buyer-1", athleteUserId: null, athleteEmail: ALT, ...over });

  beforeEach(() => {
    vi.stubEnv("ENTRY_CLAIM_SECRET", "test-secret");
    mocks.getUserSession.mockResolvedValue(null);
    mocks.registration.findUnique.mockResolvedValue(linkedEntry());
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  const token = () => signEntryRefund({ registrationId: REG, athleteEmail: ALT })!;

  it("proves the entry without a sign-in, and records the entry's own address", async () => {
    const res = await post(body({ refundToken: token(), email: "someone@else.test" }));
    expect(res.status).toBe(200);
    expect(mocks.tx.supportTicket.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ registrationId: REG, email: ALT }),
      select: { id: true, createdAt: true },
    });
    expect(mocks.sendRefundDecisionEmail).toHaveBeenCalledWith(ALT, expect.anything());
  });

  it("says the request is already in, not that a sign-in is needed", async () => {
    mocks.registration.findUnique.mockResolvedValue(linkedEntry({ status: "REFUND_REQUESTED" }));
    const res = await post(body({ refundToken: token() }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already asked/);
  });

  it("refuses a finished event through the link too", async () => {
    mocks.registration.findUnique.mockResolvedValue(
      linkedEntry({ event: { ...ownEntry().event, eventDate: "2000-01-01" } }),
    );
    const res = await post(body({ refundToken: token() }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/finished/);
  });

  it("reports a link that no longer matches its entry", async () => {
    mocks.registration.findUnique.mockResolvedValue(linkedEntry({ athleteEmail: "new.member@startline.test" }));
    const res = await post(body({ refundToken: token() }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/no longer matches/);
    expect(mocks.$transaction).not.toHaveBeenCalled();
  });

  it("never stretches one entry's link to another entry", async () => {
    const res = await post(body({ refundToken: token(), registrationId: "another-entry" }));
    expect(res.status).toBe(401);
    expect(mocks.$transaction).not.toHaveBeenCalled();
  });
});
