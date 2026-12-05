import prisma from "@/lib/prisma";
import { entryClaimMatches, readEntryRefund } from "@/lib/entry-claim-token";
import { eventHasEnded, policyToday } from "@/lib/refund-policy";

export interface RefundLinkEntry {
  registrationId: string;
  athleteName: string;
  athleteEmail: string;
  status: string;
  amountCents: number;
  event: {
    id: string;
    title: string;
    eventDate: string;
    endDate: string | null;
    city: string | null;
    state: string | null;
    status: string;
  };
}

export async function refundLinkEntry(token: string | null | undefined): Promise<RefundLinkEntry | null> {
  const claim = readEntryRefund(token);
  if (!claim) return null;
  const row = await prisma.registration.findUnique({
    where: { id: claim.registrationId },
    select: {
      id: true,
      athleteName: true,
      athleteEmail: true,
      status: true,
      amountCents: true,
      event: {
        select: { id: true, title: true, eventDate: true, endDate: true, city: true, state: true, status: true },
      },
    },
  });
  if (!row || !entryClaimMatches(claim, row)) return null;
  return {
    registrationId: row.id,
    athleteName: row.athleteName,
    athleteEmail: row.athleteEmail,
    status: row.status,
    amountCents: row.amountCents,
    event: row.event,
  };
}

export type RefundLinkProblem = "cancelled" | "requested" | "refunded" | "ended" | "free" | "unavailable";

export function refundLinkProblem(entry: RefundLinkEntry, today: string = policyToday()): RefundLinkProblem | null {
  if (entry.event.status === "CANCELLED") return "cancelled";
  if (entry.status === "REFUND_REQUESTED") return "requested";
  if (entry.status === "REFUNDED") return "refunded";
  if (entry.status !== "CONFIRMED") return "unavailable";
  if (entry.amountCents <= 0) return "free";
  if (eventHasEnded(entry.event, today)) return "ended";
  return null;
}

export const REFUND_LINK_PROBLEM_MESSAGE: Record<RefundLinkProblem, string> = {
  cancelled: "This event was cancelled, so everything you paid, booking fee included, is being refunded to your original payment method automatically.",
  requested: "You have already asked for a refund on this entry. The organiser is deciding, and you will hear by email.",
  refunded: "This entry has already been refunded.",
  ended: "This event has finished, so it can't be refunded here. If it didn't go ahead as advertised, contact Startline through the Contact page.",
  free: "This entry was free, so there is nothing to refund. You can withdraw it from Activity.",
  unavailable: "This entry can no longer be refunded.",
};
