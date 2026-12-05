import { describe, expect, it } from "vitest";
import {
  entriesPerAthlete,
  entryCheckInLabel,
  entryCheckInRefusal,
  pickSelfCheckInEntry,
  selfCheckInEntries,
} from "@/lib/check-in-entries";

const ACCOUNT = { sub: "user-sam", email: "sam@startline.test" };

function entry(overrides: Partial<{
  id: string;
  status: string;
  detailsPending: boolean;
  checkedInAt: Date | null;
  athleteUserId: string | null;
  athleteEmail: string;
}> = {}) {
  return {
    id: "reg-solo",
    status: "CONFIRMED",
    detailsPending: false,
    checkedInAt: null as Date | null,
    athleteUserId: null as string | null,
    athleteEmail: "sam@startline.test",
    ...overrides,
  };
}

describe("entryCheckInRefusal (#624)", () => {
  it("lets a confirmed, named, not-yet-checked-in entry check in", () => {
    expect(entryCheckInRefusal(entry())).toBeNull();
  });

  it("refuses the same entry checking in twice", () => {
    expect(entryCheckInRefusal(entry({ checkedInAt: new Date() }))).toBe("ALREADY_CHECKED_IN");
  });

  it("only looks at the entry itself, so a second entry under the same email still checks in", () => {
    const solo = entry({ id: "reg-solo", checkedInAt: new Date() });
    const team = entry({ id: "reg-team" });
    expect(entryCheckInRefusal(solo)).toBe("ALREADY_CHECKED_IN");
    expect(entryCheckInRefusal(team)).toBeNull();
  });

  it("refuses an entry that is no longer active", () => {
    for (const status of ["REFUND_REQUESTED", "REFUNDED", "REMOVED"]) {
      expect(entryCheckInRefusal(entry({ status }))).toBe("NOT_ACTIVE");
    }
  });

  it("refuses a team place nobody has been named on", () => {
    expect(entryCheckInRefusal(entry({ detailsPending: true }))).toBe("DETAILS_PENDING");
  });

  it("reports an inactive entry before an earlier check-in", () => {
    expect(entryCheckInRefusal(entry({ status: "REFUNDED", checkedInAt: new Date() }))).toBe("NOT_ACTIVE");
  });
});

describe("entryCheckInLabel", () => {
  it("names the event option and the team", () => {
    expect(entryCheckInLabel({ ticketLabel: "10K", teamName: "Harbour Hounds" })).toBe("10K · Team Harbour Hounds");
  });

  it("names the option alone for a solo entry", () => {
    expect(entryCheckInLabel({ ticketLabel: "Solo", teamName: null })).toBe("Solo");
  });

  it("names the team alone when the option is unknown", () => {
    expect(entryCheckInLabel({ ticketLabel: null, teamName: "Harbour Hounds" })).toBe("Team Harbour Hounds");
  });

  it("is null when there is nothing to tell entries apart by", () => {
    expect(entryCheckInLabel({ ticketLabel: "  ", teamName: undefined })).toBeNull();
  });
});

describe("selfCheckInEntries", () => {
  it("keeps every one of the athlete's own entries, solo and team alike", () => {
    const rows = [entry({ id: "reg-solo" }), entry({ id: "reg-team" })];
    expect(selfCheckInEntries(rows, ACCOUNT).map((r) => r.id)).toEqual(["reg-solo", "reg-team"]);
  });

  it("drops a place the account bought for someone else", () => {
    const rows = [
      entry({ id: "reg-own" }),
      entry({ id: "reg-friend", athleteEmail: "friend@startline.test" }),
    ];
    expect(selfCheckInEntries(rows, ACCOUNT).map((r) => r.id)).toEqual(["reg-own"]);
  });

  it("drops a team place still waiting for its member's details", () => {
    const rows = [entry({ id: "reg-pending", detailsPending: true })];
    expect(selfCheckInEntries(rows, ACCOUNT)).toEqual([]);
  });

  it("drops an entry linked to another athlete's account", () => {
    const rows = [entry({ id: "reg-linked", athleteUserId: "user-other" })];
    expect(selfCheckInEntries(rows, ACCOUNT)).toEqual([]);
  });

  it("drops entries that are no longer confirmed", () => {
    const rows = [entry({ id: "reg-refunded", status: "REFUNDED" })];
    expect(selfCheckInEntries(rows, ACCOUNT)).toEqual([]);
  });
});

describe("pickSelfCheckInEntry", () => {
  const solo = { id: "reg-solo" };
  const team = { id: "reg-team" };

  it("acts on the athlete's only entry without being told which", () => {
    expect(pickSelfCheckInEntry([solo])).toEqual({ entry: solo });
  });

  it("asks which entry when the athlete holds more than one", () => {
    expect(pickSelfCheckInEntry([solo, team])).toEqual({ error: "CHOOSE_ENTRY" });
  });

  it("acts on the named entry when there are several", () => {
    expect(pickSelfCheckInEntry([solo, team], "reg-team")).toEqual({ entry: team });
  });

  it("refuses an id that is not one of the athlete's entries", () => {
    expect(pickSelfCheckInEntry([solo], "reg-someone-else")).toEqual({ error: "NOT_FOUND" });
  });

  it("finds nothing when the athlete has no entries", () => {
    expect(pickSelfCheckInEntry([])).toEqual({ error: "NOT_FOUND" });
  });
});

describe("entriesPerAthlete", () => {
  it("counts entries per person, ignoring email case", () => {
    const counts = entriesPerAthlete([
      { email: "Sam@Startline.test" },
      { email: "sam@startline.test" },
      { email: "alex@startline.test" },
    ]);
    expect(counts.get("sam@startline.test")).toBe(2);
    expect(counts.get("alex@startline.test")).toBe(1);
  });
});
