import prisma from "@/lib/prisma";
import { ownEntryWhere } from "@/lib/own-entry";

/**
 * Who may review an organiser, and which finished races to offer a "Leave a
 * review" button on (#637).
 *
 * An athlete reviews from their own entry, by the rule refunds use
 * (lib/own-entry.ts): a teammate entered by email counts, the buyer of their
 * places does not. The review route, the reminder sweep, the race summary and
 * Activity all go through here or through `ownEntryWhere`, so a button is
 * never offered for a review the route would then refuse.
 */

export interface ReviewAccount {
  sub: string;
  email: string;
}

/** The athlete's own confirmed entry with this organiser, at this event when one is named. */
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

/**
 * Of these events, the ones the account can still review: the race finished
 * (archived, not cancelled, its end has passed), they had their own
 * confirmed entry in it, the organiser is public, and they neither belong to
 * the organisation nor have reviewed it already. There is one review per
 * athlete per organiser, so a second race with them is not asked about.
 */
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
