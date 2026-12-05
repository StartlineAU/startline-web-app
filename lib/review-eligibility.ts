import prisma from "@/lib/prisma";
import { ownEntryWhere } from "@/lib/own-entry";


export interface ReviewAccount {
  sub: string;
  email: string;
}

export async function hasOwnConfirmedEntry(
  account: ReviewAccount,
  organiserId: string,
  eventId: string | null,
): Promise<boolean> {
  const entry = await prisma.registration.findFirst({
    where: {
      organiserId,
      status: "CONFIRMED",
      ...(eventId ? { eventId } : {}),
      ...ownEntryWhere(account),
    },
    select: { id: true },
  });
  return entry != null;
}

export async function reviewableEventIds(
  account: ReviewAccount,
  eventIds: string[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const ids = [...new Set(eventIds)];
  if (ids.length === 0) return new Set();

  const events = await prisma.event.findMany({
    where: {
      id: { in: ids },
      status: "ARCHIVED",
      cancelledAt: null,
      endsAtUtc: { lte: now },
      organiser: { status: "APPROVED" },
      registrations: { some: { status: "CONFIRMED", ...ownEntryWhere(account) } },
    },
    select: { id: true, organiserId: true },
  });
  if (events.length === 0) return new Set();

  const organiserIds = [...new Set(events.map((e) => e.organiserId))];
  const [reviews, memberships] = await Promise.all([
    prisma.review.findMany({
      where: { userId: account.sub, organiserId: { in: organiserIds } },
      select: { organiserId: true },
    }),
    prisma.organiserMember.findMany({
      where: { userId: account.sub, organiserId: { in: organiserIds } },
      select: { organiserId: true },
    }),
  ]);
  const closed = new Set([...reviews, ...memberships].map((r) => r.organiserId));

  return new Set(events.filter((e) => !closed.has(e.organiserId)).map((e) => e.id));
}
