import type { Prisma } from "@prisma/client";
import { getLifecyclePhase, type EventPhase } from "@/lib/event-status";


export function profileHistoryWhere(user: { id: string }): Prisma.RegistrationWhereInput {
  return { status: "CONFIRMED", athleteUserId: user.id };
}

export function suggestedByEmailWhere(user: { id: string; email: string }): Prisma.RegistrationWhereInput {
  return {
    status: "CONFIRMED",
    athleteUserId: null,
    detailsPending: false,
    athleteEmail: { equals: user.email, mode: "insensitive" },
    OR: [{ userId: null }, { userId: { not: user.id } }],
  };
}

export function isSuggestedByEmail(
  row: { status: string; athleteUserId: string | null; detailsPending: boolean; athleteEmail: string; userId: string | null },
  user: { id: string; email: string },
): boolean {
  return (
    row.status === "CONFIRMED" &&
    row.athleteUserId === null &&
    !row.detailsPending &&
    row.athleteEmail.trim().toLowerCase() === user.email.trim().toLowerCase() &&
    row.userId !== user.id
  );
}

export const PROFILE_HISTORY_EVENT_SELECT = {
  id: true,
  title: true,
  discipline: true,
  eventDate: true,
  city: true,
  state: true,
  coverImageUrl: true,
  status: true,
  startsAtUtc: true,
  endsAtUtc: true,
  organiser: { select: { id: true, orgName: true, logoUrl: true } },
} as const;

interface LifecycleEvent {
  status: string;
  startsAtUtc: Date | string | null;
  endsAtUtc: Date | string | null;
}

const iso = (d: Date | string | null) => (d instanceof Date ? d.toISOString() : d);

export function racePhase(event: LifecycleEvent, now = Date.now()): EventPhase {
  return getLifecyclePhase(
    { status: event.status, startsAtUtc: iso(event.startsAtUtc), endsAtUtc: iso(event.endsAtUtc) },
    now,
  );
}

export function withRacePhase<
  R extends { event: LifecycleEvent & Record<string, unknown> },
>(registrations: R[], now = Date.now()) {
  return registrations.map((r) => {
    const { status, startsAtUtc, endsAtUtc, ...event } = r.event;
    return {
      ...r,
      phase: racePhase({ status, startsAtUtc, endsAtUtc }, now),
      event: event as Omit<R["event"], keyof LifecycleEvent>,
    };
  });
}

export function countCompletedRaces(registrations: { phase: EventPhase }[]): number {
  return registrations.filter((r) => r.phase === "ended").length;
}

export function raceStatusLabel(phase: EventPhase): string {
  switch (phase) {
    case "upcoming":    return "Upcoming";
    case "in_progress": return "In progress";
    case "ended":       return "Completed";
  }
}
