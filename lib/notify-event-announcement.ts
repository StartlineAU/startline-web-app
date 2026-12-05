import prisma from "@/lib/prisma";
import { sendEventAnnouncementEmails } from "@/lib/email";
import { richTextToPlainText } from "@/lib/sanitize-html";

export interface AnnouncementRecipient {
  email: string;
  name: string | null;
}

export function announcementRecipients(
  entrants: { athleteEmail: string | null; athleteName: string | null }[],
): AnnouncementRecipient[] {
  const seen = new Set<string>();
  const recipients: AnnouncementRecipient[] = [];
  for (const entrant of entrants) {
    const email = entrant.athleteEmail?.trim();
    if (!email || !email.includes("@")) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push({ email, name: entrant.athleteName });
  }
  return recipients;
}

export function announcementNotificationUserIds(
  entrants: { userId: string | null; athleteUserId: string | null; athleteEmail: string | null }[],
  accountsByEmail: { id: string; email: string }[],
): string[] {
  const byEmail = new Map(accountsByEmail.map((a) => [a.email.trim().toLowerCase(), a.id]));
  const ids = new Set<string>();
  for (const entrant of entrants) {
    if (entrant.userId) ids.add(entrant.userId);
    if (entrant.athleteUserId) ids.add(entrant.athleteUserId);
    const match = byEmail.get(entrant.athleteEmail?.trim().toLowerCase() ?? "");
    if (match) ids.add(match);
  }
  return [...ids];
}

export interface NotifyEventAnnouncementInput {
  eventId: string;
  announcementId: string;
  eventTitle: string;
  organiserName: string;
  announcementTitle: string;
  announcementBody: string;
}

export async function notifyEventAnnouncement(input: NotifyEventAnnouncementInput): Promise<number> {
  try {
    const entrants = await prisma.registration.findMany({
      where: { eventId: input.eventId, status: "CONFIRMED" },
      orderBy: { createdAt: "asc" },
      select: { athleteEmail: true, athleteName: true, userId: true, athleteUserId: true },
    });

    await flagAnnouncementInActivity(input, entrants);

    const recipients = announcementRecipients(entrants);
    if (recipients.length === 0) return 0;

    const body = richTextToPlainText(input.announcementBody);
    return await sendEventAnnouncementEmails(
      recipients.map((recipient) => ({
        to: recipient.email,
        data: {
          athleteName: recipient.name,
          eventTitle: input.eventTitle,
          organiserName: input.organiserName,
          announcementTitle: input.announcementTitle,
          body,
        },
      })),
    );
  } catch (err) {
    console.error("Event announcement emails failed:", err);
    return 0;
  }
}

async function flagAnnouncementInActivity(
  input: NotifyEventAnnouncementInput,
  entrants: { userId: string | null; athleteUserId: string | null; athleteEmail: string | null }[],
): Promise<void> {
  try {
    const emails = [
      ...new Set(
        entrants
          .map((e) => e.athleteEmail?.trim().toLowerCase())
          .filter((e): e is string => !!e && e.includes("@")),
      ),
    ];
    const accounts = emails.length
      ? await prisma.user.findMany({
          where: { email: { in: emails, mode: "insensitive" } },
          select: { id: true, email: true },
        })
      : [];
    const userIds = announcementNotificationUserIds(entrants, accounts);
    if (userIds.length === 0) return;

    await prisma.userNotification.createMany({
      data: userIds.map((userId) => ({
        userId,
        type: "EVENT_ANNOUNCEMENT" as const,
        eventId: input.eventId,
        announcementId: input.announcementId,
        title: `New announcement: ${input.eventTitle}`,
        body: `${input.organiserName} posted "${input.announcementTitle}". Open your ticket in Activity to read it.`,
      })),
    });
  } catch (err) {
    console.error("Event announcement in-app notify failed:", err);
  }
}
