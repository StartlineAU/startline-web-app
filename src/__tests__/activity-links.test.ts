import { describe, it, expect } from "vitest";
import {
  activityEntryUrl,
  firstPendingTeamPlace,
  parseActivityLink,
  unreadAnnouncementIds,
} from "@/lib/activity-links";

describe("activityEntryUrl", () => {
  it("opens the ticket by default, as the registration email does (#617)", () => {
    expect(activityEntryUrl("https://startlineau.com", "evt-1")).toBe(
      "https://startlineau.com/activity?eventId=evt-1",
    );
  });

  it("asks for the team places from the team details email (#622)", () => {
    expect(activityEntryUrl("https://startlineau.com", "evt 1", "team-details")).toBe(
      "https://startlineau.com/activity?eventId=evt%201&details=team",
    );
  });
});

describe("parseActivityLink", () => {
  const params = (query: string) => new URLSearchParams(query);

  it("is null without an event", () => {
    expect(parseActivityLink(params(""))).toBeNull();
    expect(parseActivityLink(params("details=team"))).toBeNull();
  });

  it("reads a ticket link", () => {
    expect(parseActivityLink(params("eventId=evt-1"))).toEqual({ eventId: "evt-1", intent: "ticket" });
  });

  it("reads a team details link, and treats anything else as the ticket", () => {
    expect(parseActivityLink(params("eventId=evt-1&details=team"))).toEqual({
      eventId: "evt-1",
      intent: "team-details",
    });
    expect(parseActivityLink(params("eventId=evt-1&details=other"))?.intent).toBe("ticket");
  });

  it("round-trips what activityEntryUrl builds", () => {
    const url = new URL(activityEntryUrl("https://x.test", "evt-9", "team-details"));
    expect(parseActivityLink(url.searchParams)).toEqual({ eventId: "evt-9", intent: "team-details" });
  });
});

describe("firstPendingTeamPlace", () => {
  const place = (id: string, over: Partial<{ eventId: string; status: string; detailsPending: boolean }> = {}) => ({
    id,
    eventId: "evt-1",
    status: "CONFIRMED",
    detailsPending: true,
    ...over,
  });

  it("picks the first confirmed place on that event still to name", () => {
    const entries = [
      place("named", { detailsPending: false }),
      place("other-event", { eventId: "evt-2" }),
      place("withdrawn", { status: "REFUND_REQUESTED" }),
      place("first"),
      place("second"),
    ];
    expect(firstPendingTeamPlace(entries, "evt-1")?.id).toBe("first");
  });

  it("is null once every place is named, so the link falls back to the ticket", () => {
    expect(firstPendingTeamPlace([place("a", { detailsPending: false })], "evt-1")).toBeNull();
  });
});

describe("unreadAnnouncementIds", () => {
  it("counts only unread announcement updates about that event (#625)", () => {
    const notifications = [
      { id: "a", type: "EVENT_ANNOUNCEMENT", eventId: "evt-1", read: false },
      { id: "b", type: "EVENT_ANNOUNCEMENT", eventId: "evt-1", read: true },
      { id: "c", type: "EVENT_ANNOUNCEMENT", eventId: "evt-2", read: false },
      { id: "d", type: "WAVE_UPDATE", eventId: "evt-1", read: false },
      { id: "e", type: "EVENT_ANNOUNCEMENT", eventId: "evt-1", read: false },
    ];
    expect(unreadAnnouncementIds(notifications, "evt-1")).toEqual(["a", "e"]);
    expect(unreadAnnouncementIds(notifications, "evt-3")).toEqual([]);
  });
});
