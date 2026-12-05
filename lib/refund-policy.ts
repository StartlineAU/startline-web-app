
export type RefundTier = {
  daysBefore: number;
  percent: number;
};

export const DEFAULT_REFUND_TIERS: RefundTier[] = [
  { daysBefore: 30, percent: 100 },
  { daysBefore: 14, percent: 50 },
];

export const REFUND_PROCESS_COPY =
  "Refunds are requested through Support. The organiser decides on each request, usually within " +
  "3 business days, and Startline issues approved refunds to the original payment method. " +
  "Allow 5 to 10 business days for it to appear. A refund under the policy is a share of the " +
  "ticket price; the booking fee is not refunded. If the event is cancelled, everything paid " +
  "is refunded, booking fee included.";

export const ACL_REFUND_NOTE =
  "You must follow the Australian Consumer Law. If you cancel an event, do not supply it, or change it so it is no longer what the athlete paid for, they are still entitled to a refund of everything they paid. Your own policy cannot take that away, including inside 24 hours of the start.";

export const REFUND_CUTOFF_HOURS = 24;

export function refundWithinCutoff(startsAtUtc: Date | null | undefined, now = new Date()): boolean {
  if (!startsAtUtc) return false;
  const start = startsAtUtc instanceof Date ? startsAtUtc : new Date(startsAtUtc);
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() - now.getTime() <= REFUND_CUTOFF_HOURS * 60 * 60 * 1000;
}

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

export function refundPercentFor(tiers: RefundTier[], daysUntilEvent: number): number {
  const match = normaliseTiers(tiers).find((t) => daysUntilEvent >= t.daysBefore);
  return match?.percent ?? 0;
}

export function refundAmountCents(
  tiers: RefundTier[],
  paidCents: number,
  daysUntilEvent: number,
): number {
  const percent = refundPercentFor(tiers, daysUntilEvent);
  return Math.round((paidCents * percent) / 100);
}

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

export function changeOfMindExplanation(input: {
  tiers: RefundTier[];
  daysUntilEvent: number;
  ticketCents: number;
  feeCents: number;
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
  const dropsLater =
    sorted.some((t) => t.daysBefore < tier.daysBefore && t.percent < tier.percent) ||
    sorted[sorted.length - 1].daysBefore > 0;
  return (
    `${tier.percent}% back when you cancel ${window}: ${dollars(cents)} of the ${dollars(ticketCents)} ticket price.` +
    feeNote +
    (dropsLater ? " The refund drops as the event gets closer." : "")
  );
}

export function daysUntil(eventDate: string, today: string): number {
  const MS_PER_DAY = 86_400_000;
  const from = Date.parse(`${today}T00:00:00Z`);
  const to = Date.parse(`${eventDate}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / MS_PER_DAY);
}

export function describeTiers(tiers: RefundTier[]): string[] {
  const sorted = normaliseTiers(tiers);
  const lines: string[] = [];

  if (sorted.length === 0) {
    lines.push("No change-of-mind refunds.");
  } else {
    sorted.forEach((tier, i) => {
      const next = sorted[i + 1];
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

function dateBefore(eventDate: string, days: number): string | null {
  const start = Date.parse(`${eventDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(start)) return null;
  return DATE_LABEL.format(new Date(start - days * 86_400_000));
}

export function describeTiersWithDates(tiers: RefundTier[], eventDate: string): string[] {
  const sorted = normaliseTiers(tiers);
  if (sorted.length === 0) return describeTiers(sorted);
  if (dateBefore(eventDate, 0) == null) return describeTiers(sorted);

  const amountOf = (percent: number) =>
    percent === 100 ? "full refund" : percent === 0 ? "no refund" : `${percent}% back`;
  const lines: string[] = [];
  sorted.forEach((tier, i) => {
    const amount = amountOf(tier.percent);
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

export type RefundPreset = {
  id: string;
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

export function matchRefundPreset(tiers: RefundTier[]): RefundPreset | null {
  const key = tierKey(tiers);
  return REFUND_PRESETS.find((p) => tierKey(p.tiers) === key) ?? null;
}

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

export function policyToday(now: Date = new Date()): string {
  return POLICY_DATE.format(now);
}

export function eventHasEnded(
  event: { eventDate: string; endDate?: string | null },
  today: string = policyToday(),
): boolean {
  return (event.endDate ?? event.eventDate).slice(0, 10) < today;
}

export function changeOfMindQuote(
  entry: {
    amountCents: number;
    soldRefundTiers: unknown;
    eventRefundTiers: unknown;
    eventDate: string;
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
