import prisma from "@/lib/prisma";
import { entryClaimMatches, readEntryRefund } from "@/lib/entry-claim-token";
import { eventHasEnded, policyToday } from "@/lib/refund-policy";

/**
 * The entry a "Request a refund" link from a confirmation email stands for.
 *
 * Someone else may have entered the athlete under an address they do not sign
 * in to Startline with, so their account never sees the entry as theirs. The
 * link proves they can read the inbox the entry was sent to, which is the
 * same proof the "Add to my profile" link rests on, without adding anything
 * to a profile.
 *
 * Null unless the signature holds and the entry still carries the address the
 * link was sent to (a team swap or details edit retires old links). Whether the
 * entry can still be refunded is a separate question, `refundLinkProblem`, so
 * the page can say why instead of calling a good link expired.
 */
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

/** Why a genuine refund link's entry cannot be refunded now, or null when it can. */
export type RefundLinkProblem = "cancelled" | "requested" | "refunded" | "ended" | "free" | "unavailable";

export function refundLinkProblem(entry: RefundLinkEntry, today: string = policyToday()): RefundLinkProblem | null {
  // The cancellation moves entries to REFUNDED itself, so it is named first.
  if (entry.event.status === "CANCELLED") return "cancelled";
  if (entry.status === "REFUND_REQUESTED") return "requested";
  if (entry.status === "REFUNDED") return "refunded";
  if (entry.status !== "CONFIRMED") return "unavailable";
  if (entry.amountCents <= 0) return "free";
  if (eventHasEnded(entry.event, today)) return "ended";
  return null;
}

/** What the Refunds page says for each problem. */
export const REFUND_LINK_PROBLEM_MESSAGE: Record<RefundLinkProblem, string> = {
  cancelled: "This event was cancelled, so everything you paid, booking fee included, is being refunded to your original payment method automatically.",
  requested: "You have already asked for a refund on this entry. The organiser is deciding, and you will hear by email.",
  refunded: "This entry has already been refunded.",
  ended: "This event has finished, so it can't be refunded here. If it didn't go ahead as advertised, contact Startline through the Contact page.",
  free: "This entry was free, so there is nothing to refund. You can withdraw it from Activity.",
  unavailable: "This entry can no longer be refunded.",
};
