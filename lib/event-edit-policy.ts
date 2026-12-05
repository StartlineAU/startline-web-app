export const ORGANISER_EDITABLE_EVENT_STATUSES = ["DRAFT", "PENDING", "REJECTED", "APPROVED"] as const;

export type OrganiserEditableEventStatus = (typeof ORGANISER_EDITABLE_EVENT_STATUSES)[number];

export function organiserCanEditEvent(status: string | null | undefined): boolean {
  return ORGANISER_EDITABLE_EVENT_STATUSES.includes(status as OrganiserEditableEventStatus);
}

export function isLiveEventStatus(status: string | null | undefined): boolean {
  return status === "APPROVED" || status === "IN_PROGRESS";
}

export function organiserEditBlockedMessage(status: string): string {
  switch (status) {
    case "IN_PROGRESS":
      return "Events that are underway can't be edited. Post an announcement for updates, or contact Startline if something must change.";
    case "ARCHIVED":
      return "Completed events can't be edited.";
    case "CANCELLED":
      return "Cancelled events can't be edited.";
    default:
      return "This event can't be edited here.";
  }
}
