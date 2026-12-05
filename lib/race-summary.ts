import prisma from "@/lib/prisma";
import { racePhase } from "@/lib/profile-history";


export interface RaceSummary {
  registrationId: string;
  isOwner: boolean;
  username: string | null;
  athleteLabel: string;
  resultTime: string | null;
  resultPlacement: string | null;
  resultDistance: string | null;
  isPersonalBest: boolean;
  isTopResult: boolean;
  wave: string | null;
  bibNumber: string | null;
  teamName: string | null;
  event: {
    id: string;
    slug: string | null;
    title: string;
    discipline: string;
    eventDate: string;
    venue: string;
    city: string;
    state: string;
    coverImageUrl: string | null;
    organiser: { id: string; orgName: string | null; logoUrl: string | null };
  };
}

export type RaceSummaryResult =
  | { kind: "not_found" }
  | { kind: "not_finished"; eventPath: string }
  | { kind: "ok"; summary: RaceSummary };

interface RaceAccount {
  id: string;
  username: string | null;
  name: string | null;
  isPublic: boolean;
}

const ACCOUNT_SELECT = { id: true, username: true, name: true, isPublic: true } as const;

async function raceAccount(entry: {
  athleteUserId: string | null;
  userId: string | null;
  athleteEmail: string;
  detailsPending: boolean;
}): Promise<RaceAccount | null> {
  if (entry.athleteUserId) {
    return prisma.user.findUnique({ where: { id: entry.athleteUserId }, select: ACCOUNT_SELECT });
  }
  if (entry.detailsPending || !entry.athleteEmail) return null;
  const byEmail = await prisma.user.findFirst({
    where: { email: { equals: entry.athleteEmail, mode: "insensitive" } },
    select: ACCOUNT_SELECT,
  });
  if (!byEmail || entry.userId === byEmail.id) return null;
  return byEmail;
}

export async function getRaceSummary(
  registrationId: string,
  viewerId: string | null,
  now = Date.now(),
): Promise<RaceSummaryResult> {
  const entry = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      status: true,
      userId: true,
      athleteUserId: true,
      athleteName: true,
      athleteEmail: true,
      detailsPending: true,
      resultTime: true,
      resultPlacement: true,
      resultDistance: true,
      isPersonalBest: true,
      isTopResult: true,
      startWaveLabel: true,
      waveLabel: true,
      bibNumber: true,
      team: { select: { name: true, bibNumber: true } },
      event: {
        select: {
          id: true,
          slug: true,
          title: true,
          discipline: true,
          eventDate: true,
          venue: true,
          city: true,
          state: true,
          coverImageUrl: true,
          status: true,
          startsAtUtc: true,
          endsAtUtc: true,
          organiser: { select: { id: true, orgName: true, logoUrl: true } },
        },
      },
    },
  });
  if (!entry || entry.status !== "CONFIRMED") return { kind: "not_found" };

  const account = await raceAccount(entry);
  if (!account) return { kind: "not_found" };

  const isOwner = viewerId != null && viewerId === account.id;
  if (!isOwner && (!account.isPublic || !account.username)) return { kind: "not_found" };

  const { status, startsAtUtc, endsAtUtc, ...event } = entry.event;
  if (status === "CANCELLED" || racePhase({ status, startsAtUtc, endsAtUtc }, now) !== "ended") {
    return { kind: "not_finished", eventPath: `/events/${encodeURIComponent(event.slug ?? event.id)}` };
  }

  const athleteLabel = isOwner
    ? entry.athleteName.trim() || account.name?.trim() || account.username || "You"
    : account.username!;

  return {
    kind: "ok",
    summary: {
      registrationId: entry.id,
      isOwner,
      username: account.username,
      athleteLabel,
      resultTime: entry.resultTime,
      resultPlacement: entry.resultPlacement,
      resultDistance: entry.resultDistance,
      isPersonalBest: entry.isPersonalBest,
      isTopResult: entry.isTopResult,
      wave: entry.startWaveLabel ?? entry.waveLabel,
      bibNumber: isOwner ? (entry.team?.bibNumber ?? entry.bibNumber) : null,
      teamName: isOwner ? (entry.team?.name ?? null) : null,
      event,
    },
  };
}
