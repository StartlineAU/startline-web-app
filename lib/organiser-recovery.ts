import prisma from "@/lib/prisma";


export type RecoverableAdjustment = {
  id: string;
  kind: "REFUND" | "DISPUTE";
  stripeObjectId: string;
  amountCents: number;
  feeCents: number;
  disputeStatus: "OPEN" | "WON" | "LOST" | null;
  afterPayout: boolean;
  recoveredAt: Date | null;
  refundFailedAt?: Date | null;
  createdAt: Date;
};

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
  owedCents: number;
  recoveredCents: number;
  outstandingCents: number;
  lines: RecoveryLine[];
}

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
