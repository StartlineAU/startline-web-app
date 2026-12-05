import type { OrganiserRole } from "@prisma/client";

export interface OrganiserNotificationSource {
  email: string;
  contactEmail: string | null;
  notifyManagers: boolean;
  pendingClaim: boolean;
  members: { role: OrganiserRole; user: { email: string } }[];
}

export const ORGANISER_RECIPIENTS_SELECT = {
  email: true,
  contactEmail: true,
  notifyManagers: true,
  pendingClaim: true,
  members: { select: { role: true, user: { select: { email: true } } } },
} as const;

export function organiserNotificationRecipients(organiser: OrganiserNotificationSource): string[] {
  if (organiser.pendingClaim) return [];

  const candidates = [
    organiser.email,
    organiser.contactEmail,
    ...organiser.members
      .filter((m) => m.role === "OWNER" || organiser.notifyManagers)
      .map((m) => m.user.email),
  ];

  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const candidate of candidates) {
    const email = candidate?.trim();
    if (!email || !email.includes("@")) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push(email);
  }
  return recipients;
}
