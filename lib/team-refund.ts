import prisma from "@/lib/prisma";
import { RefundError, issueEntryRefund, refundEntrySelect } from "@/lib/issue-entry-refund";
import { entryPaidCents } from "@/lib/stripe-refunds";
import { TEAM_HELD_STATUSES } from "@/lib/team-tickets";

export interface TeamRefundResult {
  refunded: { id: string; athleteName: string; refundCents: number }[];
  failed: { id: string; athleteName: string; error: string }[];
}

export type TeamRefundMode =
  | { kind: "percent"; percent: number | null }
  | { kind: "ticket" }
  | { kind: "full" };

export async function refundTeammates(
  teamId: string,
  excludeId: string,
  mode: TeamRefundMode,
): Promise<TeamRefundResult> {
  const teamPercent =
    mode.kind !== "percent"
      ? 100
      : mode.percent ??
        (
          await prisma.registration.findFirst({
            where: { teamId, status: "REFUNDED", refundPercent: { not: null } },
            select: { refundPercent: true },
          })
        )?.refundPercent ??
        null;

  const mates = await prisma.registration.findMany({
    where: { teamId, id: { not: excludeId }, status: { in: TEAM_HELD_STATUSES } },
    select: refundEntrySelect,
  });
  const refunded: TeamRefundResult["refunded"] = [];
  const failed: TeamRefundResult["failed"] = [];
  for (const mate of mates) {
    try {
      let entry = mate;
      if (mode.kind === "full" || mode.kind === "ticket") {
        const cents = mode.kind === "full" ? entryPaidCents(mate) : Math.min(mate.amountCents, entryPaidCents(mate));
        entry = await prisma.registration.update({
          where: { id: mate.id },
          data: { refundAmountCents: cents, refundPercent: 100 },
          select: refundEntrySelect,
        });
      } else if (mate.refundAmountCents == null && teamPercent != null) {
        const refundAmountCents = Math.round((mate.amountCents * teamPercent) / 100);
        entry = await prisma.registration.update({
          where: { id: mate.id },
          data: { refundAmountCents, refundPercent: teamPercent },
          select: refundEntrySelect,
        });
      }
      const result = await issueEntryRefund(entry);
      refunded.push({ id: mate.id, athleteName: mate.athleteName, refundCents: result.refundCents });
    } catch (err) {
      console.error("Team refund failed for", mate.id, err);
      failed.push({
        id: mate.id,
        athleteName: mate.athleteName,
        error: err instanceof RefundError ? err.message : "Stripe did not accept the refund.",
      });
    }
  }
  return { refunded, failed };
}
