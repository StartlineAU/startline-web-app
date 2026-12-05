import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { addDays, format } from "date-fns";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  writeAuditLog: vi.fn(),
  syncEventSchedules: vi.fn(),
  eventChangeCreate: vi.fn(),
  eventChangeFindFirst: vi.fn(),
  registrationCount: vi.fn(),
  registrationUpdateMany: vi.fn(),
  eventRevisionUpdateMany: vi.fn(),
  organiserFindUnique: vi.fn(),
  executeRaw: vi.fn(),
}));

vi.mock("@/lib/amplify-server", () => ({
  getAdminSession: async () => mocks.session(),
}));
vi.mock("@/lib/prisma", () => {
  const client: Record<string, unknown> = {
    event: {
      findUnique: mocks.eventFindUnique,
      update: mocks.eventUpdate,
    },
    eventChange: { create: mocks.eventChangeCreate, findFirst: mocks.eventChangeFindFirst },
    registration: { count: mocks.registrationCount, updateMany: mocks.registrationUpdateMany },
    eventRevision: { updateMany: mocks.eventRevisionUpdateMany },
    organiser: { findUnique: mocks.organiserFindUnique },
  };
  client.$transaction = (fn: (tx: unknown) => unknown) => fn(client);
  client.$executeRaw = mocks.executeRaw;
  return { default: client };
});
vi.mock("@/lib/notify-event-change", () => ({ notifyEventChange: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/notify-event-revision", () => ({ notifyOrganiserRevisionSuperseded: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/event-scheduler", () => ({
  syncEventSchedules: mocks.syncEventSchedules,
  cancelEventSchedules: vi.fn(),
}));

import { PATCH } from "@/app/api/admin/events/[id]/route";

const eventDate = format(addDays(new Date(), 30), "yyyy-MM-dd");

const baseEvent = {
  id: "evt-1",
  organiserId: "org-1",
  status: "APPROVED",
  title: "Original title",
  discipline: "running",
  eventDate,
  endDate: null,
  startTime: "07:00",
  endTime: "10:00",
  state: "VIC",
  waves: [{ label: "General", price: "45" }],
  registrationType: "startline",
};

const patch = (body: Record<string, unknown>) =>
  PATCH(
    new NextRequest("http://localhost/api/admin/events/evt-1", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "evt-1" }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.session.mockResolvedValue({ sub: "admin-1" });
  mocks.eventFindUnique.mockResolvedValue({ ...baseEvent, organiser: { verified: true } });
  mocks.eventChangeCreate.mockResolvedValue({ id: "chg-1" });
  mocks.eventChangeFindFirst.mockResolvedValue({ id: "baseline" });
  mocks.registrationCount.mockResolvedValue(0);
  mocks.registrationUpdateMany.mockResolvedValue({ count: 0 });
  mocks.eventRevisionUpdateMany.mockResolvedValue({ count: 0 });
  mocks.syncEventSchedules.mockResolvedValue(undefined);
  mocks.writeAuditLog.mockResolvedValue(undefined);
  mocks.executeRaw.mockResolvedValue(0);
  mocks.eventUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const defined = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
    return { ...baseEvent, ...defined };
  });
});

describe("PATCH /api/admin/events/[id] — cancelled events", () => {
  it("refuses any edit, so a cancelled event can't be reopened", async () => {
    mocks.eventFindUnique.mockResolvedValue({ ...baseEvent, status: "CANCELLED", organiser: { verified: true } });

    const res = await patch({ title: "Back on", submit: true });

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CANCELLED");
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/events/[id] — edit history", () => {
  it("records the fields that changed with before and after values", async () => {
    const res = await patch({ title: "New title" });

    expect(res.status).toBe(200);
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit.meta.changedFields).toContain("title");
    expect(audit.meta.changes.title).toEqual({ from: "Original title", to: "New title" });
    expect(audit.meta.status).toBe("APPROVED");
  });

  it("keeps a live event live and records ticket-tier changes", async () => {
    const waves = [{ label: "General", price: "55" }];

    const res = await patch({ waves });

    expect(res.status).toBe(200);
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit.meta.changedFields).toContain("waves");
    expect(audit.meta.changes.waves).toEqual({
      from: baseEvent.waves,
      to: waves,
    });
    expect(audit.meta.status).toBe("APPROVED");
  });
});

// An admin edits through the same editor as the organiser, so the same refund
// rules apply: a changed policy freezes what was already sold under the old
// one, and refundFollowsOrg is honoured rather than dropped.
describe("PATCH /api/admin/events/[id] — refund policy", () => {
  const ORG_TIERS = [{ daysBefore: 7, percent: 100 }];
  const OWN_TIERS = [{ daysBefore: 0, percent: 100 }];
  const updateData = () => mocks.eventUpdate.mock.calls[0][0].data as Record<string, unknown>;
  const existing = (extra: Record<string, unknown>) =>
    mocks.eventFindUnique.mockResolvedValue({ ...baseEvent, ...extra, organiser: { verified: true } });

  it("freezes entries already sold before changing an event's own policy", async () => {
    existing({ refundFollowsOrg: false, refundTiers: ORG_TIERS });
    const res = await patch({ refundFollowsOrg: false, refundTiers: OWN_TIERS, refundPolicy: "Stricter." });
    expect(res.status).toBe(200);
    expect(updateData()).toMatchObject({ refundFollowsOrg: false, refundTiers: OWN_TIERS, refundPolicy: "Stricter." });
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    // The freeze runs before the event's tiers are overwritten.
    expect(mocks.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.eventUpdate.mock.invocationCallOrder[0]);
  });

  // The path the admin editor can reach: its refund card is read-only, but a
  // free event is saved with no tiers, so making every ticket free changes them.
  it("freezes entries already sold when the tickets are made free", async () => {
    existing({ refundFollowsOrg: false, refundTiers: ORG_TIERS });
    const res = await patch({ waves: [{ label: "General", price: "0" }], refundFollowsOrg: false, refundTiers: [] });
    expect(res.status).toBe(200);
    expect(updateData().refundTiers).toEqual([]);
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
  });

  it("takes the event off the organisation's policy when told to, so an organisation save cannot undo it", async () => {
    existing({ refundFollowsOrg: true, refundTiers: ORG_TIERS });
    await patch({ refundFollowsOrg: false, refundTiers: OWN_TIERS });
    expect(updateData().refundFollowsOrg).toBe(false);
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
  });

  it("leaves a following event on the organisation's policy when the editor sends tiers", async () => {
    existing({ refundFollowsOrg: true, refundTiers: ORG_TIERS });
    await patch({ title: "Changed", refundTiers: OWN_TIERS });
    expect(updateData().refundTiers).toBeUndefined();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("does not freeze when the tiers are unchanged", async () => {
    existing({ refundFollowsOrg: false, refundTiers: OWN_TIERS });
    await patch({ title: "Changed", refundFollowsOrg: false, refundTiers: OWN_TIERS });
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("returns the event to its organisation's policy", async () => {
    existing({ refundFollowsOrg: false, refundTiers: OWN_TIERS });
    mocks.organiserFindUnique.mockResolvedValue({ refundTiers: ORG_TIERS, refundPolicy: "Org notes" });
    await patch({ refundFollowsOrg: true, refundTiers: OWN_TIERS });
    expect(mocks.organiserFindUnique.mock.calls[0][0].where).toEqual({ id: "org-1" });
    expect(updateData()).toMatchObject({ refundFollowsOrg: true, refundTiers: ORG_TIERS, refundPolicy: "Org notes" });
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
  });
});
