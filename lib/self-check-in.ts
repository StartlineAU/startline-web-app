import prisma from "@/lib/prisma";
import { entryBib } from "@/lib/team-entries";
import { athleteSeesBibs } from "@/lib/race-features";
import { entryCheckInLabel, selfCheckInEntries } from "@/lib/check-in-entries";

const ENTRY_SELECT = {
  id: true,
  athleteName: true,
  athleteEmail: true,
  athleteUserId: true,
  status: true,
  detailsPending: true,
  // The event option bought at checkout (the ticket tier), not the start wave.
  waveLabel: true,
  bibNumber: true,
  checkedInAt: true,
  team: { select: { name: true, bibNumber: true } },
} as const;

/**
 * Every entry the signed-in athlete may check themselves in for at this event,
 * oldest first. Found by the account's verified email or its athlete link,
 * then narrowed to their own places (see `selfCheckInEntries`).
 */
export async function loadSelfCheckInEntries(
  eventId: string,
  session: { sub: string; email: string },
) {
  const rows = await prisma.registration.findMany({
    where: {
      eventId,
      status: "CONFIRMED",
      OR: [
        { athleteUserId: session.sub },
        { athleteEmail: { equals: session.email, mode: "insensitive" } },
      ],
    },
    orderBy: { createdAt: "asc" },
    select: ENTRY_SELECT,
  });
  return selfCheckInEntries(rows, session);
}

export type SelfCheckInRow = Awaited<ReturnType<typeof loadSelfCheckInEntries>>[number];

/**
 * One entry as the check-in screen shows it. `entryLabel` says which race it
 * is ("10K · Team Harbour Hounds"), so an athlete holding two entries can see
 * which one they are checking in. A bib stays private until the organiser
 * shares bibs (#566); a team member shows the team's.
 */
export function presentSelfCheckInEntry(row: SelfCheckInRow, features: Parameters<typeof athleteSeesBibs>[0]) {
  return {
    id: row.id,
    athleteName: row.athleteName,
    ticketLabel: row.waveLabel,
    // Kept for older app builds, which read the option from here.
    waveLabel: row.waveLabel,
    teamName: row.team?.name ?? null,
    entryLabel: entryCheckInLabel({ ticketLabel: row.waveLabel, teamName: row.team?.name }),
    bibNumber: athleteSeesBibs(features) ? entryBib(row) : null,
    checkedInAt: row.checkedInAt,
  };
}
