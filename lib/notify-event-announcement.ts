import prisma from "@/lib/prisma";
import { sendEventAnnouncementEmails } from "@/lib/email";
import { richTextToPlainText } from "@/lib/sanitize-html";

export interface AnnouncementRecipient {
  email: string;
  name: string | null;
}

/**
 * One email per address, even when a family entered several athletes on it.
 * Addresses are compared case-insensitively and blanks are skipped.
 */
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

export interface NotifyEventAnnouncementInput {
  eventId: string;
  eventTitle: string;
  organiserName: string;
  announcementTitle: string;
  /** The sanitised rich text exactly as stored on the announcement. */
  announcementBody: string;
}

/**
 * Email everyone holding a confirmed entry that the organiser posted an
 * announcement. Releases and refunds are left out: those entries no longer
 * hold a place in the event.
 *
 * Best effort. The announcement is already saved, so a mail failure must not
 * turn the post into an error; the announcement still shows on every ticket.
 * Returns how many messages Resend accepted.
 */
export async function notifyEventAnnouncement(input: NotifyEventAnnouncementInput): Promise<number> {
  try {
    const entrants = await prisma.registration.findMany({
      where: { eventId: input.eventId, status: "CONFIRMED" },
      orderBy: { createdAt: "asc" },
      select: { athleteEmail: true, athleteName: true },
    });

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
