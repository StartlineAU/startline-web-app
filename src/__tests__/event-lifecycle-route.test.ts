import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  syncEventSchedules: vi.fn(),
  eventsOwingCancellationRefunds: vi.fn(),
  processCancellationRefunds: vi.fn(),
  pendingOrderDeleteMany: vi.fn(),
  rateLimitDeleteMany: vi.fn(),
  notifyFinishedEvents: vi.fn(),
  notifyEventFinished: vi.fn(),
  sweepUncapturedAuthorisations: vi.fn(),
  sweepExpiredHolds: vi.fn(),
}));

vi.mock("@/lib/registration-holds", () => ({
  sweepExpiredHolds: mocks.sweepExpiredHolds,
}));

vi.mock("@/lib/authorisation-sweep", () => ({
  sweepUncapturedAuthorisations: mocks.sweepUncapturedAuthorisations,
}));

vi.mock("@/lib/notify-event-finished", () => ({
  notifyFinishedEvents: mocks.notifyFinishedEvents,
  notifyEventFinished: mocks.notifyEventFinished,
}));

vi.mock("@/lib/event-cancellation", () => ({
  eventsOwingCancellationRefunds: mocks.eventsOwingCancellationRefunds,
  processCancellationRefunds: mocks.processCancellationRefunds,
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    event: {
      findMany: mocks.findMany,
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
    },
    pendingOrder: { deleteMany: mocks.pendingOrderDeleteMany },
    rateLimit: { deleteMany: mocks.rateLimitDeleteMany },
    $transaction: mocks.transaction,
  },
}));

vi.mock("@/lib/event-scheduler", () => ({
  syncEventSchedules: mocks.syncEventSchedules,
}));

import { POST } from "@/app/api/internal/events/lifecycle/route";

const SECRET = "test-lifecycle-secret";

const request = (query = "sweep=1", secret: string | null = SECRET) =>
  POST(new NextRequest(`http://localhost/api/internal/events/lifecycle?${query}`, {
    method: "POST",
    headers: secret == null ? {} : { "x-event-lifecycle-secret": secret },
  }));

beforeEach(() => {
  vi.clearAllMocks();
  process.env.EVENT_LIFECYCLE_SECRET = SECRET;
  mocks.findMany.mockResolvedValue([
    {
      id: "evt-1",
      status: "APPROVED",
      startsAtUtc: new Date("2026-10-30T00:00:00.000Z"),
      endsAtUtc: new Date("2026-10-30T02:00:00.000Z"),
    },
  ]);
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
  mocks.syncEventSchedules.mockResolvedValue(undefined);
  mocks.eventsOwingCancellationRefunds.mockResolvedValue([]);
  mocks.processCancellationRefunds.mockResolvedValue({ refunded: 0, failed: 0, released: 0, refundedCents: 0 });
  mocks.pendingOrderDeleteMany.mockResolvedValue({ count: 0 });
  mocks.rateLimitDeleteMany.mockResolvedValue({ count: 0 });
  mocks.notifyFinishedEvents.mockResolvedValue(0);
  mocks.notifyEventFinished.mockResolvedValue(false);
  mocks.sweepUncapturedAuthorisations.mockResolvedValue({
    found: 0, confirmed: [], released: [], skipped: [], failed: [], deferred: 0,
  });
  mocks.sweepExpiredHolds.mockResolvedValue({ deleted: 0, cancelled: 0, failed: 0 });
});

afterEach(() => {
  delete process.env.EVENT_LIFECYCLE_SECRET;
});

describe("POST /api/internal/events/lifecycle", () => {
  it("rejects a request without the shared secret", async () => {
    const res = await request("sweep=1", null);
    expect(res.status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects a request with the wrong secret", async () => {
    const res = await request("sweep=1", "wrong");
    expect(res.status).toBe(401);
  });

  it("retries outstanding cancellation refunds on a sweep", async () => {
    mocks.eventsOwingCancellationRefunds.mockResolvedValue(["evt-cancelled"]);
    mocks.processCancellationRefunds.mockResolvedValue({ refunded: 2, failed: 1, released: 0, refundedCents: 9000 });

    const res = await request();
    const body = await res.json();

    expect(mocks.processCancellationRefunds).toHaveBeenCalledWith("evt-cancelled");
    expect(body.cancellationRefunds).toEqual({ events: 1, refunded: 2, failed: 1 });
  });

  it("tells organisations about finished events on a sweep (#561)", async () => {
    mocks.notifyFinishedEvents.mockResolvedValue(2);
    const body = await (await request()).json();
    expect(mocks.notifyFinishedEvents).toHaveBeenCalled();
    expect(body.finishedNotices).toBe(2);
  });

  it("announces a targeted event only once it has finished", async () => {
    mocks.findUnique.mockResolvedValue({
      status: "APPROVED",
      startsAtUtc: new Date("2026-10-30T00:00:00.000Z"),
      endsAtUtc: new Date("2026-10-30T02:00:00.000Z"),
    });
    mocks.notifyEventFinished.mockResolvedValue(true);
    const body = await (await request("eventId=evt-1")).json();
    expect(mocks.notifyEventFinished).toHaveBeenCalledWith("evt-1", expect.any(Date));
    expect(mocks.notifyFinishedEvents).not.toHaveBeenCalled();
    expect(body.finishedNotices).toBe(1);
  });

  it("keeps the sweep's answer when the finished notices fail", async () => {
    mocks.notifyFinishedEvents.mockRejectedValue(new Error("db"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request();
    expect(res.status).toBe(200);
    expect((await res.json()).finishedNotices).toBe(0);
    error.mockRestore();
  });

  it("does not retry cancellation refunds on a targeted call", async () => {
    mocks.findUnique.mockResolvedValue(null);
    await request("eventId=evt-1");
    expect(mocks.eventsOwingCancellationRefunds).not.toHaveBeenCalled();
  });

  it("advances due transitions and reconciles live schedules", async () => {
    const res = await request();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ checked: 1, archived: 1, started: 1, scheduleFailures: 0 });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.syncEventSchedules).toHaveBeenCalledWith(
      expect.objectContaining({ id: "evt-1" }),
      expect.any(Date),
    );
  });

  it("refreshes a targeted event without running the full sweep", async () => {
    mocks.findUnique.mockResolvedValue({
      id: "evt-1",
      status: "IN_PROGRESS",
      startsAtUtc: new Date("2026-10-30T00:00:00.000Z"),
      endsAtUtc: new Date("2026-10-30T02:00:00.000Z"),
    });

    const res = await request("eventId=evt-1");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.findUnique).toHaveBeenCalled();
    expect(body).toMatchObject({ checked: 1, archived: 0, started: 0 });
  });

  it("answers 500 when a schedule sync fails, so the run counts as failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.syncEventSchedules.mockRejectedValue(new Error("scheduler down"));
    const res = await request();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, scheduleFailures: 1 });
  });

  it("purges expired pending orders and dead rate-limit rows on a sweep", async () => {
    mocks.pendingOrderDeleteMany.mockResolvedValue({ count: 3 });
    mocks.rateLimitDeleteMany.mockResolvedValue({ count: 7 });
    const res = await request();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ purgedOrders: 3, purgedRateLimits: 7 });
  });

  describe("uncaptured authorisations (#638)", () => {
    it("confirms or releases them on a sweep and reports the counts", async () => {
      mocks.sweepUncapturedAuthorisations.mockResolvedValue({
        found: 4, confirmed: ["pi_a"], released: ["pi_b"], skipped: ["pi_d"], failed: ["pi_c"], deferred: 0,
      });
      const res = await request();
      expect(res.status).toBe(200);
      expect((await res.json()).authorisations).toEqual({
        found: 4, confirmed: 1, released: 1, skipped: 1, failed: 1, deferred: 0,
      });
    });

    it("runs before the pending orders it needs are purged", async () => {
      await request();
      expect(mocks.sweepUncapturedAuthorisations.mock.invocationCallOrder[0])
        .toBeLessThan(mocks.pendingOrderDeleteMany.mock.invocationCallOrder[0]);
    });

    it("does not run on a targeted call", async () => {
      mocks.findUnique.mockResolvedValue(null);
      await request("eventId=evt-1");
      expect(mocks.sweepUncapturedAuthorisations).not.toHaveBeenCalled();
    });

    it("keeps the sweep's answer when Stripe search fails", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.sweepUncapturedAuthorisations.mockRejectedValue(new Error("Stripe down"));
      const res = await request();
      expect(res.status).toBe(200);
      expect((await res.json()).authorisations).toBeNull();
      error.mockRestore();
    });
  });

  describe("expired checkout holds (#639)", () => {
    it("clears them on a sweep and reports the counts", async () => {
      mocks.sweepExpiredHolds.mockResolvedValue({ deleted: 3, cancelled: 2, failed: 1 });
      const res = await request();
      expect(res.status).toBe(200);
      expect((await res.json()).holds).toEqual({ deleted: 3, cancelled: 2, failed: 1 });
    });

    it("does not run on a targeted call", async () => {
      mocks.findUnique.mockResolvedValue(null);
      await request("eventId=evt-1");
      expect(mocks.sweepExpiredHolds).not.toHaveBeenCalled();
    });

    it("keeps the sweep's answer when the hold sweep fails", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.sweepExpiredHolds.mockRejectedValue(new Error("db down"));
      const res = await request();
      expect(res.status).toBe(200);
      expect((await res.json()).holds).toBeNull();
      error.mockRestore();
    });
  });
});
