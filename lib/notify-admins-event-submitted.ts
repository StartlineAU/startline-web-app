import prisma from "@/lib/prisma";
import { sendEventSubmittedForReviewEmails } from "@/lib/email";
import { approvalBlocker } from "@/lib/event-approval";
import { listAdminReviewRecipients } from "@/lib/admin-notification-recipients";

export async function notifyAdminsEventSubmitted(eventId: string): Promise<{ emailed: number }> {
  const event = await prisma.event.findUnique({
    where:  { id: eventId },
    select: {
      id: true, title: true, status: true, eventDate: true, city: true, state: true,
      discipline: true, registrationType: true, waves: true,
      organiser: {
        select: { orgName: true, contactName: true, email: true, abn: true, stripeOnboardingComplete: true },
      },
    },
  });

  if (!event || event.status !== "PENDING") return { emailed: 0 };

  const recipients = await listAdminReviewRecipients();
  if (recipients.length === 0) return { emailed: 0 };

  await sendEventSubmittedForReviewEmails(recipients, {
    eventId:       event.id,
    eventTitle:    event.title,
    organiserName: event.organiser.orgName || event.organiser.contactName || event.organiser.email,
    eventDate:     event.eventDate || null,
    city:          event.city || null,
    state:         event.state || null,
    discipline:    event.discipline || null,
    blocker:       approvalBlocker(event),
  });

  return { emailed: recipients.length };
}
