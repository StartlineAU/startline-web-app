import type { Metadata } from "next";
import prisma from "@/lib/prisma";
import { entryClaimMatches, readEntryClaim } from "@/lib/entry-claim-token";
import ClaimRaceClient, { type ClaimSummary } from "./ClaimRaceClient";

export const metadata: Metadata = {
  title: "Add a race to your profile",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function ClaimRacePage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const raw = (await searchParams).t;
  const token = typeof raw === "string" ? raw : null;
  if (!token) return <ClaimRaceClient token={null} summary={null} />;

  const claim = readEntryClaim(token);
  const row = claim
    ? await prisma.registration.findUnique({
        where: { id: claim.registrationId },
        select: {
          id: true,
          athleteEmail: true,
          athleteName: true,
          status: true,
          event: { select: { id: true, title: true, eventDate: true, city: true, state: true } },
        },
      })
    : null;
  const valid = claim && row && entryClaimMatches(claim, row) && row.status === "CONFIRMED";
  if (!valid) return <ClaimRaceClient token={token} summary={null} />;

  const summary: ClaimSummary = {
    registrationId: row.id,
    athleteName: row.athleteName,
    eventId: row.event.id,
    eventTitle: row.event.title,
    eventDate: row.event.eventDate,
    place: [row.event.city, row.event.state].filter(Boolean).join(", "),
  };
  return <ClaimRaceClient token={token} summary={summary} />;
}
