import type { NotificationType } from "@prisma/client";

export interface OrganiserNotificationPreferences {
  notifyEventApproved: boolean;
  notifyEventRejected: boolean;
  notifyNewRegistration: boolean;
  notifyEventFinished: boolean;
}

export const NOTIFICATION_PREFERENCE_FIELD = {
  EVENT_APPROVED:   "notifyEventApproved",
  EVENT_REJECTED:   "notifyEventRejected",
  NEW_REGISTRATION: "notifyNewRegistration",
  EVENT_FINISHED:   "notifyEventFinished",
} as const satisfies Partial<Record<NotificationType, keyof OrganiserNotificationPreferences>>;

export function wantsNotification(
  organiser: OrganiserNotificationPreferences,
  type: NotificationType,
): boolean {
  const field = (NOTIFICATION_PREFERENCE_FIELD as Partial<Record<NotificationType, keyof OrganiserNotificationPreferences>>)[type];
  if (!field) return true;
  return organiser[field] !== false;
}
