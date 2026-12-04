import { describe, it, expect } from "vitest";
import {
  describeTiersWithDates,
  DEFAULT_REFUND_TIERS,
  REFUND_PRESETS,
  daysUntil,
  describeTiers,
  eventHasEnded,
  matchRefundPreset,
  parseLegacyPolicy,
  parseTiers,
  refundAmountCents,
  refundPercentFor,
  refundWithinCutoff,
  tiersAreValid,
  type RefundTier,
} from "@/lib/refund-policy";

describe("refundWithinCutoff", () => {
  const now = new Date("2027-03-01T00:00:00Z");

  it("blocks a refund inside the last 24 hours", () => {
    expect(refundWithinCutoff(new Date("2027-03-01T12:00:00Z"), now)).toBe(true);
  });

  it("allows one more than 24 hours out", () => {
    expect(refundWithinCutoff(new Date("2027-03-02T01:00:00Z"), now)).toBe(false);
  });

  it("treats a start already passed as inside the cutoff", () => {
    expect(refundWithinCutoff(new Date("2027-02-28T00:00:00Z"), now)).toBe(true);
  });

  it("does not block an entry with no start time", () => {
    expect(refundWithinCutoff(null, now)).toBe(false);
  });
});

const TIERS: RefundTier[] = [
  { daysBefore: 30, percent: 100 },
  { daysBefore: 14, percent: 50 },
];

describe("refundPercentFor", () => {
  it.each([
    [45, 100],
    [31, 100],
    [30, 100], // boundary: exactly 30 days out still gets the full refund
    [29, 50],
    [15, 50],
    [14, 50], // boundary: exactly 14 days out still gets half
    [13, 0],
    [1, 0],
    [0, 0], // race day
  ])("gives %i days out %i percent", (days, expected) => {
    expect(refundPercentFor(TIERS, days)).toBe(expected);
  });

  it("returns nothing for an empty policy", () => {
    expect(refundPercentFor([], 365)).toBe(0);
  });

  it("returns nothing once the event has passed", () => {
    expect(refundPercentFor(TIERS, -1)).toBe(0);
  });

  it("sorts tiers so the order they were entered does not matter", () => {
    const reversed: RefundTier[] = [
      { daysBefore: 14, percent: 50 },
      { daysBefore: 30, percent: 100 },
    ];
    expect(refundPercentFor(reversed, 45)).toBe(100);
    expect(refundPercentFor(reversed, 20)).toBe(50);
  });

  it("ignores tiers with out-of-range percentages", () => {
    const bad: RefundTier[] = [{ daysBefore: 30, percent: 150 }, { daysBefore: 10, percent: 25 }];
    expect(refundPercentFor(bad, 60)).toBe(25);
  });
});

describe("refundAmountCents", () => {
  it("returns the whole amount paid on a full refund", () => {
    expect(refundAmountCents(TIERS, 13455, 45)).toBe(13455);
  });

  it("rounds a partial refund to the nearest cent", () => {
    // 50% of $134.55 is $67.275, which must not leak a fraction of a cent.
    expect(refundAmountCents(TIERS, 13455, 20)).toBe(6728);
  });

  it("is zero outside every window", () => {
    expect(refundAmountCents(TIERS, 13455, 3)).toBe(0);
  });

  it("is zero on a free entry", () => {
    expect(refundAmountCents(TIERS, 0, 45)).toBe(0);
  });
});

describe("daysUntil", () => {
  it("counts whole days between two ISO dates", () => {
    expect(daysUntil("2026-09-20", "2026-08-30")).toBe(21);
  });

  it("is zero on the day of the event", () => {
    expect(daysUntil("2026-08-30", "2026-08-30")).toBe(0);
  });

  it("goes negative once the event has passed", () => {
    expect(daysUntil("2026-08-29", "2026-08-30")).toBe(-1);
  });

  it("crosses a month boundary correctly", () => {
    expect(daysUntil("2026-03-01", "2026-02-27")).toBe(2);
  });
});

describe("describeTiers", () => {
  it("describes each window and closes off the tail", () => {
    expect(describeTiers(TIERS)).toEqual([
      "30+ days before: full refund.",
      "14 to 29 days before: 50% back.",
      "Under 14 days before: no refund.",
    ]);
  });

  it("says so plainly when there are no refunds", () => {
    expect(describeTiers([])).toEqual(["No change-of-mind refunds."]);
  });

  it("omits the tail line when the last tier runs to race day", () => {
    expect(describeTiers([{ daysBefore: 0, percent: 100 }])).toEqual([
      "Any time before the event: full refund.",
    ]);
  });

  it("does not describe a 0-day tier as a numbered window", () => {
    expect(describeTiers([{ daysBefore: 30, percent: 100 }, { daysBefore: 0, percent: 50 }])).toEqual([
      "30+ days before: full refund.",
      "Under 30 days before: 50% back.",
    ]);
  });
});

describe("matchRefundPreset", () => {
  it("recognises each preset it ships with", () => {
    for (const preset of REFUND_PRESETS) {
      expect(matchRefundPreset(preset.tiers)?.id).toBe(preset.id);
    }
  });

  it("matches regardless of the order the tiers arrive in", () => {
    expect(matchRefundPreset([{ daysBefore: 14, percent: 50 }, { daysBefore: 30, percent: 100 }])?.id)
      .toBe("tiered");
  });

  it("treats an empty policy as the no-refunds preset", () => {
    expect(matchRefundPreset([])?.id).toBe("none");
  });

  it("returns null for a bespoke policy so it is kept, not snapped to a preset", () => {
    expect(matchRefundPreset([{ daysBefore: 21, percent: 100 }, { daysBefore: 7, percent: 50 }])).toBeNull();
  });

  it("every preset is a valid policy", () => {
    for (const preset of REFUND_PRESETS) {
      expect(tiersAreValid(preset.tiers)).toBe(true);
    }
  });
});

describe("parseTiers", () => {
  it("reads tiers back off a JSON column", () => {
    expect(parseTiers([{ daysBefore: 30, percent: 100 }])).toEqual([
      { daysBefore: 30, percent: 100 },
    ]);
  });

  it.each([null, undefined, "no refunds", 42, {}])("returns empty for %s", (value) => {
    expect(parseTiers(value)).toEqual([]);
  });

  it("drops malformed entries rather than throwing", () => {
    expect(parseTiers([{ daysBefore: "30", percent: 100 }, { daysBefore: 14, percent: 50 }]))
      .toEqual([{ daysBefore: 14, percent: 50 }]);
  });
});

describe("parseLegacyPolicy", () => {
  it("maps the full-refund preset onto a tier", () => {
    expect(parseLegacyPolicy("Full refund 30+ days out")).toEqual({
      tiers: [{ daysBefore: 30, percent: 100 }],
      notes: "",
    });
  });

  it("maps the half-refund preset, en dash or hyphen", () => {
    const expected = { tiers: [{ daysBefore: 14, percent: 50 }], notes: "" };
    expect(parseLegacyPolicy("50% refund 14–30 days")).toEqual(expected);
    expect(parseLegacyPolicy("50% refund 14-30 days")).toEqual(expected);
  });

  it("leaves the retired deferrals label in the notes instead of dropping it", () => {
    // Deferrals are no longer modelled, so the phrase is not a preset any more.
    // It must survive as notes rather than being silently stripped.
    expect(parseLegacyPolicy("Deferrals accepted")).toBeNull();
    expect(parseLegacyPolicy("No refunds. Deferrals accepted")).toEqual({
      tiers: [],
      notes: "Deferrals accepted",
    });
  });

  it("maps no-refunds onto an empty tier list", () => {
    expect(parseLegacyPolicy("No refunds")).toEqual({
      tiers: [],
      notes: "",
    });
  });

  it("handles the concatenated presets the old form produced", () => {
    const result = parseLegacyPolicy("Full refund 30+ days out. 50% refund 14–30 days");
    expect(result).toEqual({
      tiers: [
        { daysBefore: 30, percent: 100 },
        { daysBefore: 14, percent: 50 },
      ],
      notes: "",
    });
  });

  it("keeps trailing custom text as notes", () => {
    const result = parseLegacyPolicy("Full refund 30+ days out. Injury exemptions at our discretion");
    expect(result?.tiers).toEqual([{ daysBefore: 30, percent: 100 }]);
    expect(result?.notes).toBe("Injury exemptions at our discretion");
  });

  it("returns null for text matching no preset, so it stays as notes", () => {
    expect(parseLegacyPolicy("Email us and we'll sort something out")).toBeNull();
    expect(parseLegacyPolicy("")).toBeNull();
  });
});

describe("DEFAULT_REFUND_TIERS", () => {
  it("is a coherent policy out of the box", () => {
    expect(refundPercentFor(DEFAULT_REFUND_TIERS, 40)).toBe(100);
    expect(refundPercentFor(DEFAULT_REFUND_TIERS, 20)).toBe(50);
    expect(refundPercentFor(DEFAULT_REFUND_TIERS, 5)).toBe(0);
  });
});

describe("policyToday", () => {
  it("counts the date in Sydney, not UTC", async () => {
    const { policyToday } = await import("@/lib/refund-policy");
    // 8am AEST on 2 June is still 1 June in UTC.
    expect(policyToday(new Date("2026-06-01T22:00:00Z"))).toBe("2026-06-02");
    // 8am AEDT on 2 December is still 1 December in UTC.
    expect(policyToday(new Date("2026-12-01T21:00:00Z"))).toBe("2026-12-02");
    expect(policyToday(new Date("2026-06-01T10:00:00Z"))).toBe("2026-06-01");
  });
});

describe("describeTiersWithDates", () => {
  it("states each window as dates counted back from the event", () => {
    expect(describeTiersWithDates([{ daysBefore: 30, percent: 100 }, { daysBefore: 14, percent: 50 }], "2027-03-31")).toEqual([
      "Until 1 Mar 2027: full refund.",
      "2 Mar 2027 to 17 Mar 2027: 50% back.",
      "From 18 Mar 2027: no refund.",
    ]);
  });

  it("runs an always-refundable policy to the 24-hour cutoff", () => {
    expect(describeTiersWithDates([{ daysBefore: 0, percent: 100 }], "2027-03-31")).toEqual([
      "Until 24 hours before the start: full refund.",
    ]);
  });

  it("never says no refunds outright, and falls back without a date", () => {
    expect(describeTiersWithDates([], "2027-03-31")).toEqual(["No change-of-mind refunds."]);
    expect(describeTiersWithDates([{ daysBefore: 30, percent: 100 }], "")).toEqual([
      "30+ days before: full refund.",
      "Under 30 days before: no refund.",
    ]);
  });
});

describe("eventHasEnded", () => {
  it("is false on the day itself and true from the next day", () => {
    expect(eventHasEnded({ eventDate: "2026-06-01" }, "2026-05-31")).toBe(false);
    expect(eventHasEnded({ eventDate: "2026-06-01" }, "2026-06-01")).toBe(false);
    expect(eventHasEnded({ eventDate: "2026-06-01" }, "2026-06-02")).toBe(true);
  });

  it("counts a multi-day event from its last day", () => {
    const event = { eventDate: "2026-06-01", endDate: "2026-06-03" };
    expect(eventHasEnded(event, "2026-06-03")).toBe(false);
    expect(eventHasEnded(event, "2026-06-04")).toBe(true);
  });

  it("ignores a time on a stored date", () => {
    expect(eventHasEnded({ eventDate: "2026-06-01T00:00:00.000Z", endDate: null }, "2026-06-01")).toBe(false);
  });
});
