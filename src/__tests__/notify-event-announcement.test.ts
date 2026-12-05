import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  registrationFindMany: vi.fn(),
  userFindMany: vi.fn(),
  userNotificationCreateMany: vi.fn(),
  sendEventAnnouncementEmails: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    registration: { findMany: mocks.registrationFindMany },
    user: { findMany: mocks.userFindMany },
    userNotification: { createMany: mocks.userNotificationCreateMany },
  },
}));

vi.mock("@/lib/email", () => ({
  sendEventAnnouncementEmails: mocks.sendEventAnnouncementEmails,
}));

import { notifyEventAnnouncement } from "@/lib/notify-event-announcement";

const input = {
  eventId: "evt-1",
  announcementId: "ann-1",
  eventTitle: "Harbour 10K",
  organiserName: "Apex",
  announcementTitle: "Start moved to 7am",
  announcementBody: "<p>See you there.</p>",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.registrationFindMany.mockResolvedValue([
    { userId: "buyer", athleteUserId: null, athleteEmail: "Harper@Example.com", athleteName: "Harper Jones" },
  ]);
  mocks.userFindMany.mockResolvedValue([{ id: "harper", email: "harper@example.com" }]);
  mocks.userNotificationCreateMany.mockResolvedValue({ count: 2 });
  mocks.sendEventAnnouncementEmails.mockResolvedValue(1);
});

describe("notifyEventAnnouncement (#625)", () => {
  it("flags each account with an unread update tied to the announcement, and emails", async () => {
    await expect(notifyEventAnnouncement(input)).resolves.toBe(1);

    // Only confirmed entries are told.
    expect(mocks.registrationFindMany.mock.calls[0][0].where).toEqual({ eventId: "evt-1", status: "CONFIRMED" });
    // Accounts are matched on the lower-cased address, case-insensitively.
    expect(mocks.userFindMany.mock.calls[0][0].where).toEqual({
      email: { in: ["harper@example.com"], mode: "insensitive" },
    });

    const rows = mocks.userNotificationCreateMany.mock.calls[0][0].data;
    expect(rows.map((r: { userId: string }) => r.userId).sort()).toEqual(["buyer", "harper"]);
    for (const row of rows) {
      expect(row).toMatchObject({ type: "EVENT_ANNOUNCEMENT", eventId: "evt-1", announcementId: "ann-1" });
      expect(row.body).toContain("Start moved to 7am");
    }
    expect(mocks.sendEventAnnouncementEmails).toHaveBeenCalledTimes(1);
  });

  it("still emails when the in-app write fails", async () => {
    mocks.userNotificationCreateMany.mockRejectedValue(new Error("db down"));

    await expect(notifyEventAnnouncement(input)).resolves.toBe(1);
    expect(mocks.sendEventAnnouncementEmails).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when no entrant has an account", async () => {
    mocks.registrationFindMany.mockResolvedValue([
      { userId: null, athleteUserId: null, athleteEmail: "guest@example.com", athleteName: "Guest" },
    ]);
    mocks.userFindMany.mockResolvedValue([]);

    await notifyEventAnnouncement(input);
    expect(mocks.userNotificationCreateMany).not.toHaveBeenCalled();
    expect(mocks.sendEventAnnouncementEmails).toHaveBeenCalledTimes(1);
  });
});
