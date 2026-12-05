import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: {} }));
vi.mock("@/lib/registration-confirm", () => ({
  ensureParticipantUsers: vi.fn(),
  entryIdentityKey: vi.fn(),
}));
vi.mock("@/lib/organiser-blocks", () => ({ isBlockedByOrganiser: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/team-members", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/team-members")>()),
  findHeldEntryFor: vi.fn().mockResolvedValue(null),
}));

import type { Prisma } from "@prisma/client";
import { applySwap } from "@/lib/team-swap";
import { createEmptyParticipant } from "@/lib/registration-form";

const holder = {
  id: "reg-1",
  status: "CONFIRMED",
  athleteName: "Sam Lee",
  athleteEmail: "sam@startline.test",
  firstName: "Sam",
  lastName: "Lee",
  dateOfBirth: "1990-01-01",
  gender: null,
  mobile: "0400000000",
  emergencyContactName: "Kim Lee",
  emergencyContactPhone: "0400000001",
  userId: "user-sam",
  detailsPending: false,
  waveLabel: "Team of 2",
  amountCents: 5000,
  platformFeeCents: 250,
};

describe("handing a team place to someone else", () => {
  it("issues a new ticket QR, so the previous holder's saved one no longer checks anyone in", async () => {
    const update = vi.fn().mockResolvedValue({});
    const tx = {
      registration: { findFirst: vi.fn().mockResolvedValue(holder), update },
      teamMemberChange: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as Prisma.TransactionClient;

    await applySwap(
      tx,
      { eventId: "evt-1", teamId: "team-1", registrationId: "reg-1", organiserId: "org-1" },
      {
        ...createEmptyParticipant(),
        firstName: "Alex",
        lastName: "Ray",
        email: "alex@startline.test",
        dateOfBirth: "1992-02-02",
      },
      {},
      "organiser@startline.test",
    );

    const token = update.mock.calls[0][0].data.ticketToken;
    expect(token).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });
});
