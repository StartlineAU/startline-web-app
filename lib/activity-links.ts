/**
 * Links from an email into an athlete's entry in Activity (#617, #622).
 *
 * `/activity?eventId=<id>` opens that event's ticket, and asks a signed-out
 * visitor to sign in first. `&details=team` lands on adding the team members
 * still to name instead, for the "add your team's details" email. Both the
 * emails and the Activity page read the shape from here.
 */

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

/** Read the link back off the page's search params. Null without an event. */
export function parseActivityLink(params: { get(name: string): string | null }): ActivityLink | null {
  const eventId = params.get("eventId");
  if (!eventId) return null;
  return {
    eventId,
    intent: params.get("details") === TEAM_DETAILS ? "team-details" : "ticket",
  };
}

/**
 * The team place a "team details" link should open: the first confirmed place
 * on that event still waiting for its member. Null once every place is named,
 * when the link falls back to the ticket.
 */
export function firstPendingTeamPlace<T extends { eventId: string; status: string; detailsPending: boolean }>(
  entries: T[],
  eventId: string,
): T | null {
  return entries.find((e) => e.eventId === eventId && e.status === "CONFIRMED" && e.detailsPending) ?? null;
}

/** Ids of the unread announcement updates about one event (#625). */
export function unreadAnnouncementIds(
  notifications: { id: string; type?: string; eventId: string | null; read: boolean }[],
  eventId: string,
): string[] {
  return notifications
    .filter((n) => n.type === "EVENT_ANNOUNCEMENT" && !n.read && n.eventId === eventId)
    .map((n) => n.id);
}
