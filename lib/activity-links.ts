
export type ActivityLinkIntent = "ticket" | "team-details";

const TEAM_DETAILS = "team";

export function activityEntryUrl(
  siteUrl: string,
  eventId: string,
  intent: ActivityLinkIntent = "ticket",
): string {
  const url = `${siteUrl}/activity?eventId=${encodeURIComponent(eventId)}`;
  return intent === "team-details" ? `${url}&details=${TEAM_DETAILS}` : url;
}

export interface ActivityLink {
  eventId: string;
  intent: ActivityLinkIntent;
}

export function parseActivityLink(params: { get(name: string): string | null }): ActivityLink | null {
  const eventId = params.get("eventId");
  if (!eventId) return null;
  return {
    eventId,
    intent: params.get("details") === TEAM_DETAILS ? "team-details" : "ticket",
  };
}

export function firstPendingTeamPlace<T extends { eventId: string; status: string; detailsPending: boolean }>(
  entries: T[],
  eventId: string,
): T | null {
  return entries.find((e) => e.eventId === eventId && e.status === "CONFIRMED" && e.detailsPending) ?? null;
}

export function unreadAnnouncementIds(
  notifications: { id: string; type?: string; eventId: string | null; read: boolean }[],
  eventId: string,
): string[] {
  return notifications
    .filter((n) => n.type === "EVENT_ANNOUNCEMENT" && !n.read && n.eventId === eventId)
    .map((n) => n.id);
}
