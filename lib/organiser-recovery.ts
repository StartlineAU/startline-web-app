import prisma from "@/lib/prisma";

/**
 * What organisers still owe Startline, per event (#636).
 *
 * Money only becomes owed by hand once an event has been paid out: before that,
 * lib/payout.ts takes refunds and lost disputes off the payout itself. After
 * it, lib/payment-adjustments.ts records the refund or dispute with
 * `afterPayout` and tells admins to recover it from the organiser (terms 5.6).
 * This totals those records and what admins have marked recovered.
 *
 * Refunds Startline issues itself are not counted: they reverse the transfer
 * (lib/stripe-refunds.ts), so Stripe takes the organiser's share back from
 * their balance without anyone chasing it.
 *
 * The Registration columns #636 names (organiserRecoveryOwedCents and
 * organiserRecoveredCents) were dropped in 20261108020000_reviewed_refunds, so
 * these records are the only place an amount owed is still written.
 */

export type RecoverableAdjustment = {
  id: string;
  kind: "REFUND" | "DISPUTE";
  stripeObjectId: string;
  amountCents: number;
  feeCents: number;
  disputeStatus: "OPEN" | "WON" | "LOST" | null;
  afterPayout: boolean;
  recoveredAt: Date | null;
  /** The refund failed in Stripe after it was recorded: nothing left. */
  refundFailedAt?: Date | null;
  createdAt: Date;
};

/**
 * Cents the organiser owes for one adjustment, recovered or not. A refund after
 * payout is owed in full; a lost dispute is owed with Stripe's dispute fee. An
 * open dispute is not owed yet, and a won one never is. A refund that failed
 * never left Startline's balance, so it is not owed either.
 */
export function adjustmentOwedCents(
  a: Pick<RecoverableAdjustment, "kind" | "amountCents" | "feeCents" | "disputeStatus" | "afterPayout" | "refundFailedAt">,
): number {
  if (!a.afterPayout || a.refundFailedAt) return 0;
  if (a.kind === "REFUND") return a.amountCents;
  if (a.disputeStatus === "LOST") return a.amountCents + a.feeCents;
  return 0;
}

export interface RecoveryLine {
  adjustmentId: string;
  kind: "REFUND" | "DISPUTE";
  stripeObjectId: string;
  owedCents: number;
  recoveredAt: string | null;
  createdAt: string;
}

export interface EventRecovery {
  eventId: string;
  title: string;
  organiser: { id: string; orgName: string | null };
  /** Everything owed for this event, recovered or not. */
  owedCents: number;
  recoveredCents: number;
  /** owedCents - recoveredCents: what the organiser still has to pay back. */
  outstandingCents: number;
  lines: RecoveryLine[];
}

/** Sum one event's adjustments into owed, recovered and outstanding. */
export function summariseRecovery(adjustments: RecoverableAdjustment[]): {
  owedCents: number;
  recoveredCents: number;
  outstandingCents: number;
  lines: RecoveryLine[];
} {
  let owedCents = 0;
  let recoveredCents = 0;
  const lines: RecoveryLine[] = [];
  for (const a of adjustments) {
    const owed = adjustmentOwedCents(a);
    if (owed <= 0) continue;
    owedCents += owed;
    if (a.recoveredAt) recoveredCents += owed;
    lines.push({
      adjustmentId: a.id,
      kind: a.kind,
      stripeObjectId: a.stripeObjectId,
      owedCents: owed,
      recoveredAt: a.recoveredAt?.toISOString() ?? null,
      createdAt: a.createdAt.toISOString(),
    });
  }
  return { owedCents, recoveredCents, outstandingCents: owedCents - recoveredCents, lines };
}

/** Events whose organiser still owes something, most owed first. */
export async function getOutstandingRecoveries(): Promise<EventRecovery[]> {
  const events = await prisma.event.findMany({
    where: {
      paymentAdjustments: {
        some: {
          afterPayout: true,
          recoveredAt: null,
          refundFailedAt: null,
          OR: [{ kind: "REFUND" }, { kind: "DISPUTE", disputeStatus: "LOST" }],
        },
      },
    },
    select: {
      id: true,
      title: true,
      organiser: { select: { id: true, orgName: true } },
      paymentAdjustments: {
        where: { afterPayout: true },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          kind: true,
          stripeObjectId: true,
          amountCents: true,
          feeCents: true,
          disputeStatus: true,
          afterPayout: true,
          recoveredAt: true,
          refundFailedAt: true,
          createdAt: true,
        },
      },
    },
  });

  return events
    .map((event) => ({
      eventId: event.id,
      title: event.title,
      organiser: event.organiser,
      ...summariseRecovery(event.paymentAdjustments as RecoverableAdjustment[]),
    }))
    .filter((e) => e.outstandingCents > 0)
    .sort((a, b) => b.outstandingCents - a.outstandingCents);
}

/**
 * Record that an amount owed after payout has been recovered from the
 * organiser. Returns the cents recovered, or null when the adjustment is not
 * an outstanding debt (unknown, before payout, nothing owed, already marked).
 */
export async function markRecovered(adjustmentId: string, now: Date = new Date()): Promise<{ eventId: string; cents: number } | null> {
  const adjustment = await prisma.paymentAdjustment.findUnique({
    where: { id: adjustmentId },
    select: {
      eventId: true,
      kind: true,
      amountCents: true,
      feeCents: true,
      disputeStatus: true,
      afterPayout: true,
      recoveredAt: true,
      refundFailedAt: true,
    },
  });
  if (!adjustment || adjustment.recoveredAt) return null;
  const cents = adjustmentOwedCents(adjustment);
  if (cents <= 0) return null;

  const updated = await prisma.paymentAdjustment.updateMany({
    where: { id: adjustmentId, recoveredAt: null },
    data: { recoveredAt: now },
  });
  return updated.count === 1 ? { eventId: adjustment.eventId, cents } : null;
}
