import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  retrieve: vi.fn(),
  confirmPaidOrder: vi.fn(),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({ paymentIntents: { search: mocks.search, retrieve: mocks.retrieve } }),
}));
vi.mock("@/lib/paid-order-confirm", () => ({ confirmPaidOrder: mocks.confirmPaidOrder }));

import {
  SWEEP_MAX_PER_RUN,
  selectSweepable,
  sweepSearchQuery,
  sweepUncapturedAuthorisations,
} from "@/lib/authorisation-sweep";

const NOW = new Date("2026-12-05T10:00:00.000Z");
const nowSeconds = NOW.getTime() / 1000;
const minutesAgo = (minutes: number) => nowSeconds - minutes * 60;

const intent = (id: string, overrides: Partial<Stripe.PaymentIntent> = {}) => ({
  id,
  status: "requires_capture",
  created: minutesAgo(90),
  metadata: { eventId: "evt-1", organiserId: "org-1" },
  ...overrides,
}) as Stripe.PaymentIntent;

describe("sweepSearchQuery", () => {
  it("asks for uncaptured intents created over an hour ago", () => {
    expect(sweepSearchQuery(NOW)).toBe(`status:'requires_capture' AND created<${minutesAgo(60)}`);
  });
});

describe("selectSweepable (#638)", () => {
  it("takes checkout intents authorised over an hour ago", () => {
    const picked = selectSweepable([intent("pi_old")], NOW);
    expect(picked.map((pi) => pi.id)).toEqual(["pi_old"]);
  });

  it("leaves an authorisation under an hour old to the webhook and the status poll", () => {
    expect(selectSweepable([intent("pi_fresh", { created: minutesAgo(20) })], NOW)).toEqual([]);
  });

  it("skips intents checkout did not make", () => {
    const picked = selectSweepable([
      intent("pi_no_event", { metadata: { organiserId: "org-1" } }),
      intent("pi_no_org", { metadata: { eventId: "evt-1" } }),
      intent("pi_none", { metadata: {} }),
    ], NOW);
    expect(picked).toEqual([]);
  });

  it("skips one captured or released since the search index was built", () => {
    const picked = selectSweepable([
      intent("pi_captured", { status: "succeeded" }),
      intent("pi_released", { status: "canceled" }),
    ], NOW);
    expect(picked).toEqual([]);
  });

  it("takes the oldest first, up to the per-run cap", () => {
    const intents = Array.from({ length: SWEEP_MAX_PER_RUN + 5 }, (_, i) =>
      intent(`pi_${i}`, { created: minutesAgo(61 + i) }));
    const picked = selectSweepable(intents, NOW);
    expect(picked).toHaveLength(SWEEP_MAX_PER_RUN);
    expect(picked[0].id).toBe(`pi_${SWEEP_MAX_PER_RUN + 4}`);
    expect(picked.every((pi, i) => i === 0 || picked[i - 1].created <= pi.created)).toBe(true);
  });
});

describe("sweepUncapturedAuthorisations (#638)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.search.mockResolvedValue({ data: [], has_more: false });
    mocks.confirmPaidOrder.mockResolvedValue(null);
    mocks.retrieve.mockImplementation(async (id: string) => intent(id));
  });

  it("runs the idempotent confirm on each one and sorts the outcomes", async () => {
    mocks.search.mockResolvedValue({
      data: [intent("pi_ok"), intent("pi_full"), intent("pi_err"), intent("pi_new", { created: minutesAgo(5) })],
      has_more: false,
    });
    mocks.confirmPaidOrder.mockImplementation(async (pi: Stripe.PaymentIntent) => {
      if (pi.id === "pi_full") return "This event is sold out.";
      if (pi.id === "pi_err") throw new Error("lock timeout");
      return null;
    });

    const result = await sweepUncapturedAuthorisations(NOW);

    expect(mocks.search).toHaveBeenCalledWith(expect.objectContaining({ query: sweepSearchQuery(NOW) }));
    expect(mocks.confirmPaidOrder).toHaveBeenCalledTimes(3);
    expect(mocks.confirmPaidOrder.mock.calls.map(([pi]) => pi.id)).not.toContain("pi_new");
    expect(result).toMatchObject({
      confirmed: ["pi_ok"],
      released: ["pi_full"],
      failed: ["pi_err"],
      deferred: 0,
    });
  });

  it("carries on past a confirm that throws", async () => {
    mocks.search.mockResolvedValue({ data: [intent("pi_a"), intent("pi_b")], has_more: false });
    mocks.confirmPaidOrder.mockRejectedValueOnce(new Error("Stripe down")).mockResolvedValueOnce(null);
    const result = await sweepUncapturedAuthorisations(NOW);
    expect(result.failed).toEqual(["pi_a"]);
    expect(result.confirmed).toEqual(["pi_b"]);
  });

  it("stops starting new confirms once the run is out of time", async () => {
    mocks.search.mockResolvedValue({ data: [intent("pi_a"), intent("pi_b"), intent("pi_c")], has_more: false });
    let elapsed = 0;
    mocks.confirmPaidOrder.mockImplementation(async () => {
      elapsed += 15_000;
      return null;
    });
    const result = await sweepUncapturedAuthorisations(NOW, { timeBudgetMs: 20_000, clock: () => elapsed });
    expect(mocks.confirmPaidOrder).toHaveBeenCalledTimes(2);
    expect(result.deferred).toBe(1);
  });

  it("re-reads each intent and skips one captured or released since the search", async () => {
    mocks.search.mockResolvedValue({ data: [intent("pi_moved"), intent("pi_live")], has_more: false });
    mocks.retrieve.mockImplementation(async (id: string) =>
      intent(id, id === "pi_moved" ? { status: "succeeded" } : { amount_capturable: 6000 }));
    const result = await sweepUncapturedAuthorisations(NOW);
    expect(result.skipped).toEqual(["pi_moved"]);
    expect(result.confirmed).toEqual(["pi_live"]);
    // The fresh copy is what gets confirmed, not the search snapshot.
    expect(mocks.confirmPaidOrder).toHaveBeenCalledTimes(1);
    expect(mocks.confirmPaidOrder.mock.calls[0][0]).toMatchObject({ id: "pi_live", amount_capturable: 6000 });
  });

  it("counts a failed re-read as failed and carries on", async () => {
    mocks.search.mockResolvedValue({ data: [intent("pi_a"), intent("pi_b")], has_more: false });
    mocks.retrieve.mockRejectedValueOnce(new Error("Stripe down"));
    const result = await sweepUncapturedAuthorisations(NOW);
    expect(result.failed).toEqual(["pi_a"]);
    expect(result.confirmed).toEqual(["pi_b"]);
  });

  it("lets a search failure reach the worker", async () => {
    mocks.search.mockRejectedValue(new Error("Stripe down"));
    await expect(sweepUncapturedAuthorisations(NOW)).rejects.toThrow("Stripe down");
    expect(mocks.confirmPaidOrder).not.toHaveBeenCalled();
  });
});
