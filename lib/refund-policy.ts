/**
 * Single source of truth for event refund policies.
 *
 * A policy is a list of tiers: "this many days before the event, you get back
 * this percentage". Nothing else in the app parses or formats a policy, so the
 * organiser form, the athlete's checkout and refund dialog, the organiser's
 * refunds tab and the admin console all agree on the numbers and the wording.
 *
 * The percentage applies to the ticket price only. The Startline booking fee is
 * not refunded under the policy (terms 3.4); it comes back only when the event
 * is cancelled or the organiser refunds under the Australian Consumer Law.
 */

export type RefundTier = {
  /** Refund applies when the entry is cancelled this many days (or more) out. */
  daysBefore: number;
  /** Percentage of the amount paid returned, 0-100. */
  percent: number;
};

/** Sensible starting point for a new event: full refund a month out, half up to a fortnight. */
export const DEFAULT_REFUND_TIERS: RefundTier[] = [
  { daysBefore: 30, percent: 100 },
  { daysBefore: 14, percent: 50 },
];

/**
 * The one description of who does what, rendered identically everywhere it
 * appears. Kept here so the three surfaces cannot drift into contradicting each
 * other, which is exactly what happened before.
 */
export const REFUND_PROCESS_COPY =
  "Refunds are requested through Support. The organiser decides on each request, usually within " +
  "3 business days, and Startline issues approved refunds to the original payment method. " +
  "Allow 5 to 10 business days for it to appear. A refund under the policy is a share of the " +
  "ticket price; the booking fee is not refunded. If the event is cancelled, everything paid " +
  "is refunded, booking fee included.";

/** Shown on the organisation refund settings. Not editable. */
export const ACL_REFUND_NOTE =
  "You must follow the Australian Consumer Law. If you cancel an event, do not supply it, or change it so it is no longer what the athlete paid for, they are still entitled to a refund of everything they paid. Your own policy cannot take that away, including inside 24 hours of the start.";

/**
 * Change-of-mind refunds owe nothing once the event starts in under a day. The
 * athlete can still ask: the organiser may refund under the Australian Consumer
 * Law (event changed, not delivered) or as goodwill, which this cutoff never
 * limits.
 */
export const REFUND_CUTOFF_HOURS = 24;

export function refundWithinCutoff(startsAtUtc: Date | null | undefined, now = new Date()): boolean {
  if (!startsAtUtc) return false;
  const start = startsAtUtc instanceof Date ? startsAtUtc : new Date(startsAtUtc);
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() - now.getTime() <= REFUND_CUTOFF_HOURS * 60 * 60 * 1000;
}

/** Tiers, most generous window first. Invalid entries are dropped. */
function normaliseTiers(tiers: RefundTier[]): RefundTier[] {
  return tiers
    .filter(
      (t) =>
        Number.isFinite(t.daysBefore) &&
        Number.isFinite(t.percent) &&
        t.daysBefore >= 0 &&
        t.percent >= 0 &&
        t.percent <= 100,
    )
    .sort((a, b) => b.daysBefore - a.daysBefore);
}

/**
 * Percentage owed for an entry cancelled `daysUntilEvent` out. The first tier
 * whose window the athlete still falls inside wins; no match means no refund.
 */
export function refundPercentFor(tiers: RefundTier[], daysUntilEvent: number): number {
  const match = normaliseTiers(tiers).find((t) => daysUntilEvent >= t.daysBefore);
  return match?.percent ?? 0;
}

/** Cents owed on an entry, rounded to the nearest cent. */
export function refundAmountCents(
  tiers: RefundTier[],
  paidCents: number,
  daysUntilEvent: number,
): number {
  const percent = refundPercentFor(tiers, daysUntilEvent);
  return Math.round((paidCents * percent) / 100);
}

/**
 * The tier an entry cancelled `daysUntilEvent` out falls under, and that tier's
 * window in words ("14 to 29 days before the event"), so a quote can say why it
 * is the amount it is (#621). Null when no tier covers the date: past the last
 * window, or a policy with no change-of-mind refunds.
 */
export function refundTierFor(
  tiers: RefundTier[],
  daysUntilEvent: number,
): { tier: RefundTier; window: string } | null {
  const sorted = normaliseTiers(tiers);
  const index = sorted.findIndex((t) => daysUntilEvent >= t.daysBefore);
  if (index === -1) return null;
  const tier = sorted[index];
  const prev = sorted[index - 1];
  const dayWord = (n: number) => (n === 1 ? "day" : "days");
  let window: string;
  if (!prev) {
    window =
      tier.daysBefore === 0
        ? "any time up to 24 hours before the start"
        : `${tier.daysBefore} or more ${dayWord(tier.daysBefore)} before the event`;
  } else if (tier.daysBefore === 0) {
    window = `less than ${prev.daysBefore} ${dayWord(prev.daysBefore)} before the event`;
  } else if (tier.daysBefore === prev.daysBefore - 1) {
    window = `${tier.daysBefore} ${dayWord(tier.daysBefore)} before the event`;
  } else {
    window = `${tier.daysBefore} to ${prev.daysBefore - 1} days before the event`;
  }
  return { tier, window };
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * Why a change-of-mind refund today is what it is (#621): the percentage, the
 * policy tier it comes from, the dollar amount, and whether the booking fee
 * comes back. "You get $25.00 of the $50.00 ticket" on its own read as an
 * arbitrary number.
 *
 * `feeCents` is the booking fee this athlete paid, 0 when the organiser
 * absorbed it (then there is nothing to say about it).
 */
export function changeOfMindExplanation(input: {
  tiers: RefundTier[];
  daysUntilEvent: number;
  ticketCents: number;
  feeCents: number;
  /** Inside REFUND_CUTOFF_HOURS of the start, the policy owes nothing. */
  withinCutoff?: boolean;
}): string {
  const { tiers, daysUntilEvent, ticketCents, feeCents } = input;
  const sorted = normaliseTiers(tiers);
  const feeNote =
    feeCents > 0
      ? ` The ${dollars(feeCents)} booking fee is not refunded unless the event is cancelled.`
      : "";

  if (sorted.length === 0) {
    return `This event has no change-of-mind refunds, so you get nothing back if you cancel.${feeNote}`;
  }
  if (input.withinCutoff) {
    return `No refund when you cancel within ${REFUND_CUTOFF_HOURS} hours of the start.${feeNote}`;
  }

  const match = refundTierFor(sorted, daysUntilEvent);
  if (!match || match.tier.percent === 0) {
    const last = sorted[sorted.length - 1];
    const window = match
      ? match.window
      : `less than ${last.daysBefore} ${last.daysBefore === 1 ? "day" : "days"} before the event`;
    return `No refund when you cancel ${window}.${feeNote}`;
  }

  const { tier, window } = match;
  const cents = Math.round((ticketCents * tier.percent) / 100);
  // Later windows pay less (or nothing), so the athlete knows not to wait.
  const dropsLater =
    sorted.some((t) => t.daysBefore < tier.daysBefore && t.percent < tier.percent) ||
    sorted[sorted.length - 1].daysBefore > 0;
  return (
    `${tier.percent}% back when you cancel ${window}: ${dollars(cents)} of the ${dollars(ticketCents)} ticket price.` +
    feeNote +
    (dropsLater ? " The refund drops as the event gets closer." : "")
  );
}

/**
 * Whole days between today and the event. Both are plain ISO dates (yyyy-mm-dd),
 * compared in UTC so a late-evening request does not read as a day earlier.
 * Negative once the event has passed.
 */
export function daysUntil(eventDate: string, today: string): number {
  const MS_PER_DAY = 86_400_000;
  const from = Date.parse(`${today}T00:00:00Z`);
  const to = Date.parse(`${eventDate}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / MS_PER_DAY);
}

/**
 * Plain-English lines describing a policy, in the order an athlete reads them.
 * Returns one line per tier plus the closing "under N days" line, so callers can
 * render them as a list or join them into a sentence.
 */
export function describeTiers(tiers: RefundTier[]): string[] {
  const sorted = normaliseTiers(tiers);
  const lines: string[] = [];

  if (sorted.length === 0) {
    // Never "no refunds": the Australian Consumer Law refunds a cancelled,
    // undelivered or materially changed event whatever this policy says.
    lines.push("No change-of-mind refunds.");
  } else {
    sorted.forEach((tier, i) => {
      const next = sorted[i + 1];
      // A 0-day tier covers right up to the start, so "0+ days before" (and
      // "0 to 29 days before") reads like a typo. Say what it actually means.
      const window =
        tier.daysBefore === 0
          ? i === 0
            ? "Any time before the event"
            : `Under ${sorted[i - 1].daysBefore} days before`
          : i === 0
            ? `${tier.daysBefore}+ days before`
            : `${tier.daysBefore} to ${sorted[i - 1].daysBefore - 1} days before`;
      const amount =
        tier.percent === 100 ? "full refund" : tier.percent === 0 ? "no refund" : `${tier.percent}% back`;
      lines.push(`${window}: ${amount}.`);
      if (!next && tier.daysBefore > 0) {
        lines.push(`Under ${tier.daysBefore} days before: no refund.`);
      }
    });
  }

  return lines;
}

const DATE_LABEL = new Intl.DateTimeFormat("en-AU", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** The event date less `days`, as "12 Mar 2027". */
function dateBefore(eventDate: string, days: number): string | null {
  const start = Date.parse(`${eventDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(start)) return null;
  return DATE_LABEL.format(new Date(start - days * 86_400_000));
}

/**
 * The policy as real dates for one event, so an athlete reads "Full refund
 * until 12 Mar 2027" rather than counting days back from race day. Falls back
 * to describeTiers when the event has no usable date. A request on the last
 * date of a window still gets that window's refund.
 */
export function describeTiersWithDates(tiers: RefundTier[], eventDate: string): string[] {
  const sorted = normaliseTiers(tiers);
  if (sorted.length === 0) return describeTiers(sorted);
  if (dateBefore(eventDate, 0) == null) return describeTiers(sorted);

  const amountOf = (percent: number) =>
    percent === 100 ? "full refund" : percent === 0 ? "no refund" : `${percent}% back`;
  const lines: string[] = [];
  sorted.forEach((tier, i) => {
    const amount = amountOf(tier.percent);
    // A 0-day window runs until the change-of-mind cutoff, 24 hours before the start.
    const until = tier.daysBefore === 0 ? "24 hours before the start" : dateBefore(eventDate, tier.daysBefore);
    if (i === 0) {
      lines.push(`Until ${until}: ${amount}.`);
    } else {
      const from = dateBefore(eventDate, sorted[i - 1].daysBefore - 1);
      lines.push(`${from} to ${until}: ${amount}.`);
    }
  });
  const last = sorted[sorted.length - 1];
  if (last.daysBefore > 0) {
    lines.push(`From ${dateBefore(eventDate, last.daysBefore - 1)}: no refund.`);
  }
  return lines;
}

/**
 * The refund policies an organiser can choose from, each one complete on its own.
 *
 * The form used to offer these as independent toggles, which let an organiser
 * tick "No refunds" and "Full refund 30+ days out" together and publish a policy
 * that contradicted itself. They are mutually exclusive by construction now:
 * picking one replaces the tiers outright.
 */
export type RefundPreset = {
  id: string;
  /** Short name for the option card. */
  label: string;
  tiers: RefundTier[];
};

export const REFUND_PRESETS: RefundPreset[] = [
  { id: "tiered",       label: "Tiered refund",          tiers: DEFAULT_REFUND_TIERS },
  { id: "full-30",      label: "Full refund to 30 days", tiers: [{ daysBefore: 30, percent: 100 }] },
  { id: "full-anytime", label: "Always refundable",      tiers: [{ daysBefore: 0, percent: 100 }] },
  { id: "none",         label: "No change-of-mind refunds", tiers: [] },
];

const tierKey = (tiers: RefundTier[]) =>
  normaliseTiers(tiers)
    .map((t) => `${t.daysBefore}:${t.percent}`)
    .join(",");

/**
 * The preset a tier list corresponds to, or null when it does not match one.
 *
 * Events created before the presets existed (and the seed data) carry bespoke
 * tiers like 21/7 days. Those must keep working, so callers show them as a
 * custom policy rather than silently snapping them to the nearest preset.
 */
export function matchRefundPreset(tiers: RefundTier[]): RefundPreset | null {
  const key = tierKey(tiers);
  return REFUND_PRESETS.find((p) => tierKey(p.tiers) === key) ?? null;
}

/**
 * A policy is valid when no two rules cover the same day and every percentage is
 * in range. An empty list is valid: it means "no refunds at any time", which is a
 * deliberate choice rather than an unfinished form.
 */
export function tiersAreValid(tiers: RefundTier[]): boolean {
  const days = tiers.map((t) => t.daysBefore);
  if (new Set(days).size !== days.length) return false;
  return tiers.every(
    (t) =>
      Number.isInteger(t.daysBefore) &&
      t.daysBefore >= 0 &&
      Number.isInteger(t.percent) &&
      t.percent >= 0 &&
      t.percent <= 100,
  );
}

/** Reads unknown JSON off the Event row back into tiers, tolerating bad data. */
export function parseTiers(value: unknown): RefundTier[] {
  if (!Array.isArray(value)) return [];
  return normaliseTiers(
    value.flatMap((raw) => {
      if (typeof raw !== "object" || raw === null) return [];
      const { daysBefore, percent } = raw as Record<string, unknown>;
      if (typeof daysBefore !== "number" || typeof percent !== "number") return [];
      return [{ daysBefore, percent }];
    }),
  );
}

/**
 * Maps a legacy free-text `refundPolicy` onto tiers, for the one-off backfill.
 *
 * Before this module a policy was the four preset labels concatenated with ". ",
 * so the presets are matched by phrase. Returns null when nothing matches, which
 * means the text was custom and should stay as notes.
 *
 * "Deferrals accepted" was one of those old labels but is deliberately not
 * matched here: deferrals are no longer a thing the platform models, so the
 * phrase is left in the notes rather than being stripped out and lost.
 */
export function parseLegacyPolicy(
  text: string,
): { tiers: RefundTier[]; notes: string } | null {
  const presets: { phrase: string; tier?: RefundTier }[] = [
    { phrase: "No refunds" },
    { phrase: "Full refund 30+ days out", tier: { daysBefore: 30, percent: 100 } },
    { phrase: "50% refund 14–30 days", tier: { daysBefore: 14, percent: 50 } },
    { phrase: "50% refund 14-30 days", tier: { daysBefore: 14, percent: 50 } },
  ];

  let notes = text;
  let matched = false;
  const tiers: RefundTier[] = [];

  for (const preset of presets) {
    if (!notes.includes(preset.phrase)) continue;
    matched = true;
    notes = notes.replace(preset.phrase, "");
    if (preset.tier) tiers.push(preset.tier);
  }

  if (!matched) return null;

  return {
    tiers: normaliseTiers(tiers),
    notes: notes.replace(/^[.,\s]+|[.,\s]+$/g, "").replace(/\s*\.\s*\./g, ".").trim(),
  };
}

const POLICY_DATE = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Australia/Sydney",
});

/**
 * Today's date (YYYY-MM-DD) as a refund policy counts it. Event dates are local
 * Australian dates, so a UTC date would count an extra day until the event for
 * most of each Sydney morning and quote the wrong tier.
 */
export function policyToday(now: Date = new Date()): string {
  return POLICY_DATE.format(now);
}

/**
 * The event's last day is behind us, by the same Sydney date the payout uses
 * (`lib/payout.ts` pays an event out once `endDate ?? eventDate` is before
 * today). A refund is no longer asked for on the Refunds page from then on:
 * the organiser may already have been paid, so a late claim (an event that
 * did not go ahead as advertised) goes to Startline through Contact instead.
 */
export function eventHasEnded(
  event: { eventDate: string; endDate?: string | null },
  today: string = policyToday(),
): boolean {
  return (event.endDate ?? event.eventDate).slice(0, 10) < today;
}

/**
 * The change-of-mind refund owed on one entry when the athlete asks (#492).
 *
 * The policy is the one the entry was sold under when it has been frozen
 * (`soldRefundTiers`), else the event's current one. The percentage applies to
 * the ticket price only: the booking fee is not refunded under the policy.
 */
export function changeOfMindQuote(
  entry: {
    amountCents: number;
    soldRefundTiers: unknown;
    eventRefundTiers: unknown;
    eventDate: string;
    /** When set, a request inside REFUND_CUTOFF_HOURS of the start owes nothing. */
    startsAtUtc?: Date | null;
  },
  now: Date = new Date(),
): { percent: number; cents: number } {
  if (refundWithinCutoff(entry.startsAtUtc, now)) return { percent: 0, cents: 0 };
  const today = policyToday(now);
  const tiers = parseTiers(
    entry.soldRefundTiers != null ? entry.soldRefundTiers : entry.eventRefundTiers,
  );
  const days = daysUntil(entry.eventDate, today);
  const percent = refundPercentFor(tiers, days);
  return { percent, cents: Math.round((entry.amountCents * percent) / 100) };
}
