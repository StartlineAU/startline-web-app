import { NextResponse } from "next/server";
import { athleteRaceFields } from "@/lib/race-features";
import { entryBib } from "@/lib/team-entries";
import prisma from "@/lib/prisma";
import { getUserSession } from "@/lib/amplify-server";
import {
  changeOfMindExplanation,
  changeOfMindQuote,
  daysUntil,
  describeTiers,
  eventHasEnded,
  parseTiers,
  policyToday,
  refundWithinCutoff,
} from "@/lib/refund-policy";
import { checkInWindow } from "@/lib/check-in-window";
import { entryPaidCents } from "@/lib/stripe-refunds";
import { isSuggestedByEmail } from "@/lib/profile-history";
import { canRequestRefund, isOwnEntry } from "@/lib/own-entry";
import { reviewableEventIds } from "@/lib/review-eligibility";
import { reviewFormPath } from "@/lib/review-helpers";

export async function GET() {
  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const registrations = await prisma.registration.findMany({
    where: {
      status: { in: ["CONFIRMED", "REFUND_REQUESTED", "REFUNDED", "REMOVED"] },
      OR: [
        { userId: session.sub },
        { athleteEmail: { equals: session.email, mode: "insensitive" } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      eventId: true,
      status: true,
      athleteName: true,
      athleteEmail: true,
      soldRefundTiers: true,
      userId: true,
      athleteUserId: true,
      startWaveLabel: true,
      bibNumber: true,
      team: { select: { name: true, bibNumber: true, size: true } },
      detailsPending: true,
      checkedInAt: true,
      amountCents: true,
      platformFeeCents: true,
      feeStructure: true,
      refundPercent: true,
      refundAmountCents: true,
      refundOutsidePolicy: true,
      event: {
        select: {
          id: true,
          organiserId: true,
          title: true,
          discipline: true,
          eventDate: true,
          endDate: true,
          startTime: true,
          endTime: true,
          timeZone: true,
          startsAtUtc: true,
          endsAtUtc: true,
          checkInLeadMinutes: true,
          status: true,
          city: true,
          state: true,
          coverImageUrl: true,
          refundTiers: true,
          waveMode: true,
          bibMode: true,
        },
      },
    },
    take: 50,
  });

  const now = new Date();
  const today = policyToday(now);

  const ownConfirmed = registrations.filter((r) => r.status === "CONFIRMED" && isOwnEntry(r, session));
  const reviewable = await reviewableEventIds(session, ownConfirmed.map((r) => r.eventId), now);

  return NextResponse.json({
    name: session.name ?? null,
    registrations: registrations.map((r) => {
      const paidCents = entryPaidCents(r);
      const tiers = parseTiers(r.soldRefundTiers ?? r.event.refundTiers);
      const days = daysUntil(r.event.eventDate, today);
      const quote = changeOfMindQuote(
        {
          amountCents: r.amountCents,
          soldRefundTiers: r.soldRefundTiers,
          eventRefundTiers: r.event.refundTiers,
          eventDate: r.event.eventDate,
          startsAtUtc: r.event.startsAtUtc,
        },
        now,
      );
      const window = checkInWindow({
        eventDate: r.event.eventDate,
        endDate: r.event.endDate,
        startTime: r.event.startTime,
        endTime: r.event.endTime,
        timeZone: r.event.timeZone,
        state: r.event.state,
        status: r.event.status,
        startsAtUtc: r.event.startsAtUtc,
        endsAtUtc: r.event.endsAtUtc,
        checkInLeadMinutes: r.event.checkInLeadMinutes,
      });
      const race = athleteRaceFields(r.event, { startWaveLabel: r.startWaveLabel, bibNumber: entryBib(r) });
      return {
        id: r.id,
        eventId: r.eventId,
        status: r.status,
        athleteName: r.athleteName,
        wave: race.wave,
        bibNumber: race.bib,
        teamName: r.team?.name ?? null,
        teamSize: r.team?.size ?? null,
        detailsPending: r.detailsPending,
        onProfile: r.status === "CONFIRMED" && r.athleteUserId === session.sub,
        canAddToProfile: isSuggestedByEmail(r, { id: session.sub, email: session.email }),
        ownEntry: isOwnEntry(r, session),
        canRefund: canRequestRefund(r, session),
        reviewHref:
          reviewable.has(r.eventId) && r.status === "CONFIRMED" && isOwnEntry(r, session)
            ? reviewFormPath(r.event.organiserId, r.eventId)
            : null,
        checkedInAt: r.checkedInAt?.toISOString() ?? null,
        checkInState: window.state,
        checkInOpensAt: window.opensAt?.toISOString() ?? null,
        checkInClosesAt: window.closesAt?.toISOString() ?? null,
        timeZone: r.event.timeZone,
        paidCents,
        refundAmountCents: r.event.status === "CANCELLED"
          ? paidCents
          : r.refundAmountCents ?? quote.cents,
        eventCancelled: r.event.status === "CANCELLED",
        eventEnded: eventHasEnded(r.event, today),
        refundPercent: r.refundPercent ?? quote.percent,
        outsidePolicy: r.refundOutsidePolicy,
        ticketCents: r.amountCents,
        feeCents: paidCents - r.amountCents,
        policyLines: describeTiers(tiers),
        refundExplanation: changeOfMindExplanation({
          tiers,
          daysUntilEvent: days,
          ticketCents: r.amountCents,
          feeCents: paidCents - r.amountCents,
          withinCutoff: refundWithinCutoff(r.event.startsAtUtc, now),
        }),
        daysUntilEvent: days,
        event: r.event,
      };
    }),
  });
}
