import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
  eventUpdateMany: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationUpdateMany: vi.fn(),
  userFindMany: vi.fn(),
  notificationCreate: vi.fn(),
  sendEmails: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const client = {
    event: { findMany: mocks.eventFindMany, updateMany: mocks.eventUpdateMany },
    registration: { findMany: mocks.registrationFindMany, updateMany: mocks.registrationUpdateMany },
    user: { findMany: mocks.userFindMany },
    userNotification: { create: mocks.notificationCreate },
    $transaction: (fn: (tx: unknown) => unknown) => fn(client),
  };
  return { default: client };
});
vi.mock("@/lib/email", () => ({ sendReviewReminderEmails: mocks.sendEmails }));
vi.mock("@/lib/error-reporting", () => ({ reportCaught: vi.fn() }));

import {
  REVIEW_REMINDER_WINDOW_MS,
  reviewReminderDueAt,
  reviewReminderNotice,
  reviewReminderTiming,
  selectReviewReminderRecipients,
  sendDueReviewReminders,
  type ReminderAccount,
  type ReminderEntry,
} from "@/lib/review-reminders";

const entry = (over: Partial<ReminderEntry> = {}): ReminderEntry => ({
  id: "reg-1",
  status: "CONFIRMED",
  athleteUserId: "harper",
  athleteEmail: "harper@startline.test",
  athleteName: "Harper Jones",
  detailsPending: false,
  reviewReminderSentAt: null,
  createdAt: new Date("2026-11-01T00:00:00Z"),
  ...over,
});

const account = (over: Partial<ReminderAccount> = {}): ReminderAccount => ({
  id: "harper",
  email: "harper@startline.test",
  name: "Harper Jones",
  isBanned: false,
  notifyReviewReminders: true,
  hasReviewed: false,
  isMember: false,
  ...over,
});

describe("selectReviewReminderRecipients", () => {
  it("reminds an athlete with a confirmed entry linked to their account", () => {
    const { recipients } = selectReviewReminderRecipients([entry()], [account()]);
    expect(recipients).toEqual([
      {
        key: "harper",
        claimId: "reg-1",
        registrationIds: ["reg-1"],
        userId: "harper",
        email: "harper@startline.test",
        name: "Harper Jones",
      },
    ]);
  });

  it.each(["REFUNDED", "REFUND_REQUESTED", "CANCELLED", "REMOVED"])("leaves out a %s entry", (status) => {
    expect(selectReviewReminderRecipients([entry({ status })], [account()]).recipients).toEqual([]);
  });

  it("leaves out an athlete who has already reviewed the organiser", () => {
    const result = selectReviewReminderRecipients([entry()], [account({ hasReviewed: true })]);
    expect(result).toEqual({ recipients: [], skipped: 1 });
  });

  it("leaves out an athlete who turned review reminders off", () => {
    const result = selectReviewReminderRecipients([entry()], [account({ notifyReviewReminders: false })]);
    expect(result).toEqual({ recipients: [], skipped: 1 });
  });

  it("leaves out a member of the organisation and a banned account", () => {
    expect(selectReviewReminderRecipients([entry()], [account({ isMember: true })]).recipients).toEqual([]);
    expect(selectReviewReminderRecipients([entry()], [account({ isBanned: true })]).recipients).toEqual([]);
  });

  it("reminds a teammate entered by email, matched to their account case-insensitively", () => {
    const teammate = entry({ athleteUserId: null, athleteEmail: "Lachlan@Startline.test", athleteName: "Lachlan" });
    const { recipients } = selectReviewReminderRecipients(
      [teammate],
      [account({ id: "lachlan", email: "lachlan@startline.test", name: "Lachlan Price" })],
    );
    expect(recipients).toHaveLength(1);
    expect(recipients[0]).toMatchObject({ key: "lachlan", userId: "lachlan", email: "lachlan@startline.test" });
  });

  it("emails a teammate entered by email who has no account yet, with no feed notice", () => {
    const teammate = entry({ athleteUserId: null, athleteEmail: "new@startline.test", athleteName: "Sam New" });
    const { recipients } = selectReviewReminderRecipients([teammate], []);
    expect(recipients).toEqual([
      expect.objectContaining({ key: "email:new@startline.test", userId: null, email: "new@startline.test", name: "Sam New" }),
    ]);
  });

  it("does not ask the buyer once for every place they paid for", () => {
    // A group purchase: every row carries the buyer's account as `userId`
    // (not modelled here), only the first is theirs to race.
    const entries = [
      entry({ id: "mine" }),
      entry({ id: "friend-1", athleteUserId: null, athleteEmail: "friend1@startline.test", athleteName: "Friend One" }),
      entry({ id: "friend-2", athleteUserId: null, athleteEmail: "friend2@startline.test", athleteName: "Friend Two" }),
    ];
    const { recipients } = selectReviewReminderRecipients(entries, [account()]);
    expect(recipients.map((r) => r.key)).toEqual(["harper", "email:friend1@startline.test", "email:friend2@startline.test"]);
    expect(recipients.filter((r) => r.userId === "harper")).toHaveLength(1);
  });

  it("does not ask the buyer about a team place still waiting for its member", () => {
    const pending = entry({ athleteUserId: null, detailsPending: true, athleteName: "Team member 2" });
    expect(selectReviewReminderRecipients([pending], [account()]).recipients).toEqual([]);
  });

  it("asks an athlete with two places in the race once, claimed on the oldest", () => {
    const entries = [
      entry({ id: "b-newer", createdAt: new Date("2026-11-02T00:00:00Z") }),
      entry({ id: "a-older", athleteUserId: null, createdAt: new Date("2026-11-01T00:00:00Z") }),
    ];
    const { recipients } = selectReviewReminderRecipients(entries, [account()]);
    expect(recipients).toHaveLength(1);
    expect(recipients[0].claimId).toBe("a-older");
    expect(recipients[0].registrationIds).toEqual(["a-older", "b-newer"]);
  });

  it("does not ask again once any of the athlete's entries is stamped", () => {
    const entries = [
      entry({ id: "one", reviewReminderSentAt: new Date("2026-12-01T00:00:00Z") }),
      entry({ id: "two" }),
    ];
    expect(selectReviewReminderRecipients(entries, [account()]).recipients).toEqual([]);
  });
});

describe("reviewReminderDueAt", () => {
  it("is 9am the next morning in Sydney", () => {
    // 7pm Saturday 5 December, AEDT (UTC+11).
    expect(reviewReminderDueAt(new Date("2026-12-05T08:00:00Z"), "Australia/Sydney").toISOString())
      .toBe("2026-12-05T22:00:00.000Z");
  });

  it("uses the event's own timezone", () => {
    // 6pm 5 December in Perth (UTC+8) is due 9am 6 December there.
    expect(reviewReminderDueAt(new Date("2026-12-05T10:00:00Z"), "Australia/Perth").toISOString())
      .toBe("2026-12-06T01:00:00.000Z");
  });

  it("counts the morning after the local date the event ended on", () => {
    // 12:30am 6 December in Sydney: the next morning is 7 December.
    expect(reviewReminderDueAt(new Date("2026-12-05T13:30:00Z"), "Australia/Sydney").toISOString())
      .toBe("2026-12-06T22:00:00.000Z");
  });

  it("follows a daylight-saving change overnight", () => {
    // Ends 6pm 3 October AEST (UTC+10); clocks go forward that night, so 9am
    // on 4 October is UTC+11.
    expect(reviewReminderDueAt(new Date("2026-10-03T08:00:00Z"), "Australia/Sydney").toISOString())
      .toBe("2026-10-03T22:00:00.000Z");
  });

  it("falls back to Sydney when the event has no timezone or a bad one", () => {
    const sydney = reviewReminderDueAt(new Date("2026-12-05T08:00:00Z"), "Australia/Sydney").toISOString();
    expect(reviewReminderDueAt(new Date("2026-12-05T08:00:00Z"), null).toISOString()).toBe(sydney);
    expect(reviewReminderDueAt(new Date("2026-12-05T08:00:00Z"), "Not/AZone").toISOString()).toBe(sydney);
  });
});

describe("reviewReminderTiming", () => {
  const ends = new Date("2026-12-05T08:00:00Z");
  const due = new Date("2026-12-05T22:00:00Z");

  it("waits until the morning after, sends inside the window, drops it after", () => {
    expect(reviewReminderTiming(ends, "Australia/Sydney", new Date(due.getTime() - 60_000))).toBe("early");
    expect(reviewReminderTiming(ends, "Australia/Sydney", due)).toBe("due");
    expect(reviewReminderTiming(ends, "Australia/Sydney", new Date(due.getTime() + REVIEW_REMINDER_WINDOW_MS))).toBe("due");
    expect(reviewReminderTiming(ends, "Australia/Sydney", new Date(due.getTime() + REVIEW_REMINDER_WINDOW_MS + 1))).toBe("stale");
  });
});

describe("reviewReminderNotice", () => {
  it("names the event and the organiser", () => {
    expect(reviewReminderNotice("Harbour 10K", "Apex Endurance Events")).toEqual({
      title: "How was Harbour 10K?",
      body: "Leave a review of Apex Endurance Events so other athletes know what to expect.",
    });
  });
});

describe("sendDueReviewReminders", () => {
  const NOW = new Date("2026-12-06T00:00:00Z"); // 11am the morning after in Sydney
  const EVENT = {
    id: "evt-1",
    title: "Harbour 10K",
    timeZone: "Australia/Sydney",
    endsAtUtc: new Date("2026-12-05T08:00:00Z"),
    organiserId: "org-1",
    organiser: { orgName: "Apex Endurance Events", status: "APPROVED" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.eventFindMany.mockResolvedValue([EVENT]);
    mocks.eventUpdateMany.mockResolvedValue({ count: 1 });
    mocks.registrationFindMany.mockResolvedValue([entry()]);
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });
    mocks.userFindMany.mockResolvedValue([
      { id: "harper", email: "harper@startline.test", name: "Harper Jones", isBanned: false, notifyReviewReminders: true, reviews: [], memberships: [] },
    ]);
    mocks.notificationCreate.mockResolvedValue({});
    mocks.sendEmails.mockResolvedValue(1);
  });

  it("claims the athlete, writes the notice, emails the review link and closes the event", async () => {
    expect(await sendDueReviewReminders(NOW)).toEqual({ reminded: 1, emailed: 1 });
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: "reg-1", reviewReminderSentAt: null },
      data: { reviewReminderSentAt: NOW },
    });
    expect(mocks.notificationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: "harper", type: "REVIEW_REMINDER", eventId: "evt-1" }),
    });
    expect(mocks.sendEmails).toHaveBeenCalledWith([
      {
        to: "harper@startline.test",
        data: { athleteName: "Harper Jones", eventTitle: "Harbour 10K", eventId: "evt-1", organiserId: "org-1", organiserName: "Apex Endurance Events" },
      },
    ]);
    expect(mocks.eventUpdateMany).toHaveBeenCalledWith({
      where: { id: "evt-1", reviewRemindersSentAt: null },
      data: { reviewRemindersSentAt: NOW },
    });
  });

  it("sends nothing when an overlapping sweep claimed the athlete first", async () => {
    mocks.registrationUpdateMany.mockResolvedValue({ count: 0 });
    expect(await sendDueReviewReminders(NOW)).toEqual({ reminded: 0, emailed: 0 });
    expect(mocks.notificationCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmails).not.toHaveBeenCalled();
  });

  it("asks nobody who has already reviewed, and still closes the event", async () => {
    mocks.userFindMany.mockResolvedValue([
      { id: "harper", email: "harper@startline.test", name: null, isBanned: false, notifyReviewReminders: true, reviews: [{ id: "rev-1" }], memberships: [] },
    ]);
    expect(await sendDueReviewReminders(NOW)).toEqual({ reminded: 0, emailed: 0 });
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.eventUpdateMany).toHaveBeenCalled();
  });

  it("waits for the morning after", async () => {
    await sendDueReviewReminders(new Date("2026-12-05T21:00:00Z")); // 8am in Sydney
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.eventUpdateMany).not.toHaveBeenCalled();
  });

  it("closes a stale event without asking anyone", async () => {
    await sendDueReviewReminders(new Date("2026-12-12T00:00:00Z"));
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.eventUpdateMany).toHaveBeenCalled();
  });

  it("only looks at finished events that were not cancelled", async () => {
    await sendDueReviewReminders(NOW);
    expect(mocks.eventFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "ARCHIVED", cancelledAt: null, reviewRemindersSentAt: null }),
    }));
  });

  it("never throws into the lifecycle worker", async () => {
    mocks.eventFindMany.mockRejectedValue(new Error("db down"));
    expect(await sendDueReviewReminders(NOW)).toEqual({ reminded: 0, emailed: 0 });
  });
});
