import prisma from "@/lib/prisma";
import { wantsNotification } from "@/lib/organiser-notification-preferences";
import {
  ORGANISER_RECIPIENTS_SELECT,
  organiserNotificationRecipients,
} from "@/lib/organiser-notification-recipients";
import { sendEventFinishedEmail } from "@/lib/email";


export interface EventFinishedCounts {
  entries: number;
  checkedIn: number;
  withResults: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function eventFinishedNotice(eventTitle: string, counts: EventFinishedCounts) {
  const { entries, checkedIn, withResults } = counts;
  const title = "Event finished";

  if (entries === 0) {
    return { title, body: `"${eventTitle}" has finished. Nobody was entered this time.` };
  }

  const turnout = checkedIn > 0
    ? `${plural(entries, "athlete", "athletes")} entered and ${checkedIn} checked in.`
    : `${plural(entries, "athlete", "athletes")} entered.`;

  const results =
    withResults >= entries
      ? "Every result is posted."
      : withResults > 0
        ? `Results are posted for ${withResults} of ${entries}. Add the rest so every athlete sees their race.`
        : "Post results so athletes see their time and placing on their profile.";

  return { title, body: `"${eventTitle}" has finished. ${turnout} ${results}` };
}

const SWEEP_LIMIT = 20;

export const FINISHED_NOTICE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export function finishedRecently(endsAt: Date | null, now: Date): boolean {
  if (!endsAt) return true;
  return now.getTime() - endsAt.getTime() <= FINISHED_NOTICE_WINDOW_MS;
}

export async function notifyFinishedEvents(now: Date = new Date()): Promise<number> {
  const due = await prisma.event.findMany({
    where: { status: "ARCHIVED", finishedNotifiedAt: null },
    orderBy: { endsAtUtc: "asc" },
    take: SWEEP_LIMIT,
    select: { id: true },
  });

  let announced = 0;
  for (const { id } of due) {
    try {
      if (await notifyEventFinished(id, now)) announced++;
    } catch (err) {
      console.error(`Event finished notice failed for ${id}:`, err);
    }
  }
  return announced;
}

export async function notifyEventFinished(eventId: string, now: Date = new Date()): Promise<boolean> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      status: true,
      endsAtUtc: true,
      finishedNotifiedAt: true,
      organiserId: true,
      organiser: {
        select: {
          notifyEventApproved: true,
          notifyEventRejected: true,
          notifyNewRegistration: true,
          notifyEventFinished: true,
          ...ORGANISER_RECIPIENTS_SELECT,
        },
      },
    },
  });
  if (!event || event.status !== "ARCHIVED" || event.finishedNotifiedAt) return false;

  const claim = () =>
    prisma.event.updateMany({
      where: { id: eventId, status: "ARCHIVED", finishedNotifiedAt: null },
      data: { finishedNotifiedAt: now },
    });

  if (!finishedRecently(event.endsAtUtc, now) || !wantsNotification(event.organiser, "EVENT_FINISHED")) {
    await claim();
    return false;
  }

  const confirmed = { eventId, status: "CONFIRMED" as const };
  const [entries, checkedIn, withResults] = await Promise.all([
    prisma.registration.count({ where: confirmed }),
    prisma.registration.count({ where: { ...confirmed, checkedInAt: { not: null } } }),
    prisma.registration.count({
      where: { ...confirmed, OR: [{ resultTime: { not: null } }, { resultPlacement: { not: null } }] },
    }),
  ]);
  const counts = { entries, checkedIn, withResults };

  const sent = await prisma.$transaction(async (tx) => {
    const claimed = await tx.event.updateMany({
      where: { id: eventId, status: "ARCHIVED", finishedNotifiedAt: null },
      data: { finishedNotifiedAt: now },
    });
    if (claimed.count === 0) return false;
    await tx.notification.create({
      data: {
        organiserId: event.organiserId,
        eventId,
        type: "EVENT_FINISHED",
        ...eventFinishedNotice(event.title, counts),
      },
    });
    return true;
  });
  if (!sent) return false;

  const recipients = organiserNotificationRecipients(event.organiser);
  if (recipients.length > 0) {
    await sendEventFinishedEmail(recipients, { eventId, eventTitle: event.title, ...counts }).catch((err) =>
      console.error(`Event finished email failed for ${eventId}:`, err),
    );
  }
  return true;
}
