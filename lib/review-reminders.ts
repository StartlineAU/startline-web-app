import prisma from "@/lib/prisma";
import { DEFAULT_EVENT_TIME_ZONE, localDateTimeToUtc } from "@/lib/event-time";
import { sendReviewReminderEmails, type ReviewReminderEmailData } from "@/lib/email";
import { reportCaught } from "@/lib/error-reporting";


export const REVIEW_REMINDER_HOUR = "09:00";

export const REVIEW_REMINDER_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const MIN_LEAD_MS = 8 * 60 * 60 * 1000;

const SWEEP_LIMIT = 100;

const EVENT_LIMIT = 50;

function isoDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function reviewReminderDueAt(endsAtUtc: Date, timeZone?: string | null): Date {
  let zone = timeZone?.trim() || DEFAULT_EVENT_TIME_ZONE;
  let localDate: string;
  try {
    localDate = isoDateInZone(endsAtUtc, zone);
  } catch {
    zone = DEFAULT_EVENT_TIME_ZONE;
    localDate = isoDateInZone(endsAtUtc, zone);
  }
  const [y, m, d] = localDate.split("-").map(Number);
  const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return localDateTimeToUtc(nextDay, REVIEW_REMINDER_HOUR, zone)!;
}

export type ReminderTiming = "early" | "due" | "stale";

export function reviewReminderTiming(endsAtUtc: Date, timeZone: string | null | undefined, now: Date): ReminderTiming {
  const due = reviewReminderDueAt(endsAtUtc, timeZone).getTime();
  if (now.getTime() < due) return "early";
  if (now.getTime() - due > REVIEW_REMINDER_WINDOW_MS) return "stale";
  return "due";
}


export interface ReminderEntry {
  id: string;
  status: string;
  athleteUserId: string | null;
  athleteEmail: string;
  athleteName: string;
  detailsPending: boolean;
  reviewReminderSentAt: Date | null;
  createdAt: Date;
}

export interface ReminderAccount {
  id: string;
  email: string;
  name: string | null;
  isBanned: boolean;
  notifyReviewReminders: boolean;
  hasReviewed: boolean;
  isMember: boolean;
}

export interface ReminderRecipient {
  key: string;
  claimId: string;
  registrationIds: string[];
  userId: string | null;
  email: string;
  name: string | null;
}

export interface ReminderSelection {
  recipients: ReminderRecipient[];
  skipped: number;
}

const byAge = (a: ReminderEntry, b: ReminderEntry) =>
  a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);

export function selectReviewReminderRecipients(
  entries: ReminderEntry[],
  accounts: ReminderAccount[],
): ReminderSelection {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const byEmail = new Map(accounts.map((a) => [a.email.toLowerCase(), a]));

  const groups = new Map<string, { account: ReminderAccount | null; email: string; name: string; entries: ReminderEntry[] }>();
  for (const entry of entries) {
    if (entry.status !== "CONFIRMED") continue;
    let account: ReminderAccount | null;
    if (entry.athleteUserId) {
      account = byId.get(entry.athleteUserId) ?? null;
      if (!account) continue;
    } else {
      if (entry.detailsPending) continue;
      const email = entry.athleteEmail.trim().toLowerCase();
      if (!email) continue;
      account = byEmail.get(email) ?? null;
    }
    const email = account?.email ?? entry.athleteEmail.trim();
    const key = account ? account.id : `email:${email.toLowerCase()}`;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { account, email, name: entry.athleteName, entries: [entry] });
  }

  const recipients: ReminderRecipient[] = [];
  let skipped = 0;
  for (const [key, group] of groups) {
    if (group.entries.some((e) => e.reviewReminderSentAt)) continue;
    const { account } = group;
    if (account && (!account.notifyReviewReminders || account.hasReviewed || account.isMember || account.isBanned)) {
      skipped++;
      continue;
    }
    const sorted = [...group.entries].sort(byAge);
    recipients.push({
      key,
      claimId: sorted[0].id,
      registrationIds: sorted.map((e) => e.id),
      userId: account?.id ?? null,
      email: group.email,
      name: account?.name?.trim() || group.name.trim() || null,
    });
  }
  return { recipients, skipped };
}

export function reviewReminderNotice(eventTitle: string, organiserName: string) {
  return {
    title: `How was ${eventTitle}?`,
    body: `Leave a review of ${organiserName} so other athletes know what to expect.`,
  };
}


const ENTRY_SELECT = {
  id: true,
  status: true,
  athleteUserId: true,
  athleteEmail: true,
  athleteName: true,
  detailsPending: true,
  reviewReminderSentAt: true,
  createdAt: true,
} as const;

async function closeEvent(eventId: string, now: Date) {
  await prisma.event.updateMany({
    where: { id: eventId, reviewRemindersSentAt: null },
    data: { reviewRemindersSentAt: now },
  });
}

async function accountsFor(entries: ReminderEntry[], organiserId: string): Promise<ReminderAccount[]> {
  const ids = [...new Set(entries.flatMap((e) => (e.athleteUserId ? [e.athleteUserId] : [])))];
  const emails = [
    ...new Set(entries.flatMap((e) => (!e.athleteUserId && e.athleteEmail ? [e.athleteEmail.trim().toLowerCase()] : []))),
  ];
  if (ids.length === 0 && emails.length === 0) return [];

  const users = await prisma.user.findMany({
    where: {
      OR: [
        ...(ids.length > 0 ? [{ id: { in: ids } }] : []),
        ...(emails.length > 0 ? [{ email: { in: emails, mode: "insensitive" as const } }] : []),
      ],
    },
    select: {
      id: true,
      email: true,
      name: true,
      isBanned: true,
      notifyReviewReminders: true,
      reviews: { where: { organiserId }, select: { id: true }, take: 1 },
      memberships: { where: { organiserId }, select: { id: true }, take: 1 },
    },
  });
  return users.map(({ reviews, memberships, ...user }) => ({
    ...user,
    hasReviewed: reviews.length > 0,
    isMember: memberships.length > 0,
  }));
}

async function claimRecipient(
  recipient: ReminderRecipient,
  event: { id: string; title: string },
  organiserName: string,
  now: Date,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.registration.updateMany({
      where: { id: recipient.claimId, reviewReminderSentAt: null },
      data: { reviewReminderSentAt: now },
    });
    if (claimed.count === 0) return false;
    const others = recipient.registrationIds.filter((id) => id !== recipient.claimId);
    if (others.length > 0) {
      await tx.registration.updateMany({
        where: { id: { in: others }, reviewReminderSentAt: null },
        data: { reviewReminderSentAt: now },
      });
    }
    if (recipient.userId) {
      await tx.userNotification.create({
        data: {
          userId: recipient.userId,
          type: "REVIEW_REMINDER",
          eventId: event.id,
          ...reviewReminderNotice(event.title, organiserName),
        },
      });
    }
    return true;
  });
}

export interface ReviewReminderResult {
  reminded: number;
  emailed: number;
}

export async function sendDueReviewReminders(now: Date = new Date()): Promise<ReviewReminderResult> {
  try {
    return await remindDueEvents(now);
  } catch (err) {
    console.error("Review reminders failed:", err);
    reportCaught(err, "lifecycle:review-reminders");
    return { reminded: 0, emailed: 0 };
  }
}

async function remindDueEvents(now: Date): Promise<ReviewReminderResult> {
  const candidates = await prisma.event.findMany({
    where: {
      status: "ARCHIVED",
      cancelledAt: null,
      reviewRemindersSentAt: null,
      endsAtUtc: { not: null, lte: new Date(now.getTime() - MIN_LEAD_MS) },
    },
    orderBy: { endsAtUtc: "asc" },
    take: EVENT_LIMIT,
    select: {
      id: true,
      title: true,
      timeZone: true,
      endsAtUtc: true,
      organiserId: true,
      organiser: { select: { orgName: true, status: true } },
    },
  });

  const result: ReviewReminderResult = { reminded: 0, emailed: 0 };
  let budget = SWEEP_LIMIT;

  for (const event of candidates) {
    if (budget <= 0) break;
    try {
      const timing = reviewReminderTiming(event.endsAtUtc!, event.timeZone, now);
      if (timing === "early") continue;
      if (timing === "stale" || event.organiser.status !== "APPROVED") {
        await closeEvent(event.id, now);
        continue;
      }

      const entries = await prisma.registration.findMany({
        where: { eventId: event.id, status: "CONFIRMED" },
        select: ENTRY_SELECT,
      });
      const accounts = await accountsFor(entries, event.organiserId);
      const { recipients } = selectReviewReminderRecipients(entries, accounts);

      const organiserName = event.organiser.orgName?.trim() || "the organiser";
      const batch = recipients.slice(0, budget);
      const emails: { to: string; data: ReviewReminderEmailData }[] = [];
      for (const recipient of batch) {
        if (!(await claimRecipient(recipient, event, organiserName, now))) continue;
        result.reminded++;
        budget--;
        emails.push({
          to: recipient.email,
          data: {
            athleteName: recipient.name,
            eventTitle: event.title,
            eventId: event.id,
            organiserId: event.organiserId,
            organiserName,
          },
        });
      }

      if (emails.length > 0) {
        result.emailed += await sendReviewReminderEmails(emails).catch((err) => {
          console.error(`Review reminder emails failed for ${event.id}:`, err);
          return 0;
        });
      }
      if (batch.length === recipients.length) await closeEvent(event.id, now);
    } catch (err) {
      console.error(`Review reminders failed for ${event.id}:`, err);
    }
  }
  return result;
}
