import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUserSession: vi.fn(),
  eventFindFirst: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationFindUnique: vi.fn(),
  registrationUpdateMany: vi.fn(),
}));

vi.mock("@/lib/amplify-server", () => ({ getUserSession: mocks.getUserSession }));

vi.mock("@/lib/prisma", () => ({
  default: {
    event: { findFirst: mocks.eventFindFirst },
    registration: {
      findMany: mocks.registrationFindMany,
      findUnique: mocks.registrationFindUnique,
      updateMany: mocks.registrationUpdateMany,
    },
  },
}));

import { GET, POST } from "@/app/api/checkin/[eventId]/route";

const EVENT_ID = "evt-1";
const SESSION = { sub: "user-sam", email: "sam@startline.test", name: "Sam Lee" };

const openEvent = {
  title: "Harbour 10K",
  eventDate: "2026-12-05",
  endDate: null,
  startTime: "07:00",
  endTime: "10:00",
  timeZone: "Australia/Sydney",
  startsAtUtc: new Date(Date.now() - 5 * 60_000),
  endsAtUtc: new Date(Date.now() + 2 * 60 * 60_000),
  checkInLeadMinutes: 60,
  state: "nsw",
  venue: "Harbour Park",
  city: "Sydney",
  status: "APPROVED",
  bibMode: "OFF",
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "reg-solo",
    athleteName: "Sam Lee",
    athleteEmail: "sam@startline.test",
    athleteUserId: null,
    status: "CONFIRMED",
    detailsPending: false,
    waveLabel: "Solo",
    bibNumber: null,
    checkedInAt: null as Date | null,
    team: null as { name: string; bibNumber: string | null } | null,
    ...overrides,
  };
}

const solo = row();
const team = row({ id: "reg-team", waveLabel: "Team of 2", team: { name: "Harbour Hounds", bibNumber: null } });

const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function post(body?: unknown) {
  return POST(
    new Request(`http://localhost/api/checkin/${EVENT_ID}`, {
      method: "POST",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    params,
  );
}

describe("athlete self check-in is per entry (#624)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserSession.mockResolvedValue(SESSION);
    mocks.eventFindFirst.mockResolvedValue(openEvent);
    mocks.registrationFindMany.mockResolvedValue([solo, team]);
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("checks in the named entry and only that entry", async () => {
    const res = await post({ registrationId: "reg-team" });
    expect(res.status).toBe(200);
    expect((await res.json()).registrationId).toBe("reg-team");
    expect(mocks.registrationUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.registrationUpdateMany.mock.calls[0][0].where).toMatchObject({
      id: "reg-team",
      checkedInAt: null,
    });
  });

  it("lets a person's second entry check in after the first", async () => {
    mocks.registrationFindMany.mockResolvedValue([
      row({ checkedInAt: new Date() }),
      team,
    ]);
    const res = await post({ registrationId: "reg-team" });
    expect(res.status).toBe(200);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("refuses checking the same entry in twice and keeps the first time", async () => {
    const first = new Date(Date.now() - 10 * 60_000);
    mocks.registrationFindMany.mockResolvedValue([row({ checkedInAt: first }), team]);
    const res = await post({ registrationId: "reg-solo" });
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.code).toBe("ALREADY_CHECKED_IN");
    expect(body.checkedInAt).toBe(first.toISOString());
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses when a scan checked the entry in a moment earlier", async () => {
    const scannedAt = new Date();
    mocks.registrationUpdateMany.mockResolvedValue({ count: 0 });
    mocks.registrationFindUnique.mockResolvedValue({ checkedInAt: scannedAt });
    const res = await post({ registrationId: "reg-solo" });
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.code).toBe("ALREADY_CHECKED_IN");
    expect(body.checkedInAt).toBe(scannedAt.toISOString());
  });

  it("asks which entry instead of guessing when none is named", async () => {
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CHOOSE_ENTRY");
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it("checks in an athlete's only entry without being told which", async () => {
    mocks.registrationFindMany.mockResolvedValue([solo]);
    const res = await post();
    expect(res.status).toBe(200);
    expect(mocks.registrationUpdateMany.mock.calls[0][0].where).toMatchObject({ id: "reg-solo" });
  });

  it("will not check in a place the account bought for someone else", async () => {
    mocks.registrationFindMany.mockResolvedValue([
      solo,
      row({ id: "reg-friend", athleteEmail: "friend@startline.test", athleteName: "Alex Friend" }),
    ]);
    const res = await post({ registrationId: "reg-friend" });
    expect(res.status).toBe(404);
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it("does not check in before the window opens", async () => {
    mocks.eventFindFirst.mockResolvedValue({
      ...openEvent,
      startsAtUtc: new Date(Date.now() + 3 * 60 * 60_000),
      endsAtUtc: new Date(Date.now() + 5 * 60 * 60_000),
    });
    const res = await post({ registrationId: "reg-solo" });
    expect(res.status).toBe(409);
    expect((await res.json()).checkIn.state).toBe("before");
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it("lists every entry with which race it is, so the athlete can choose", async () => {
    const res = await GET(new Request(`http://localhost/api/checkin/${EVENT_ID}`), params);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.registration).toBeNull();
    expect(body.entries.map((e: { entryLabel: string }) => e.entryLabel)).toEqual([
      "Solo",
      "Team of 2 · Team Harbour Hounds",
    ]);
  });

  it("shows the chosen entry when one is named", async () => {
    const res = await GET(
      new Request(`http://localhost/api/checkin/${EVENT_ID}?registrationId=reg-team`),
      params,
    );
    const body = await res.json();
    expect(body.registration).toMatchObject({ id: "reg-team", teamName: "Harbour Hounds" });
  });
});
