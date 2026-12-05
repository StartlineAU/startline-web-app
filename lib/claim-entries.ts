import prisma from "@/lib/prisma";
import { lockEventEntries } from "@/lib/event-entry-lock";
import { isSuggestedByEmail } from "@/lib/profile-history";
import { entryClaimMatches, readEntryClaim } from "@/lib/entry-claim-token";


export type ClaimOutcome = "claimed" | "already-yours" | "taken" | "duplicate" | "not-allowed" | "not-found";
export type UnclaimOutcome = "removed" | "not-found";

type Db = Pick<typeof prisma, "$transaction">;

export async function claimEntry(
  opts: { registrationId: string; user: { id: string; email: string }; token?: string | null },
  db: Db = prisma,
): Promise<ClaimOutcome> {
  const { registrationId, user } = opts;
  const link = opts.token ? readEntryClaim(opts.token) : null;
  if (opts.token && (!link || link.registrationId !== registrationId)) return "not-allowed";

  return db.$transaction(async (tx) => {
    const found = await tx.registration.findUnique({
      where: { id: registrationId },
      select: { eventId: true },
    });
    if (!found) return "not-found" as const;
    await lockEventEntries(tx, found.eventId);

    const row = await tx.registration.findUnique({
      where: { id: registrationId },
      select: {
        id: true, eventId: true, status: true, userId: true, athleteUserId: true,
        athleteEmail: true, detailsPending: true,
      },
    });
    if (!row) return "not-found" as const;

    const byEmail = isSuggestedByEmail(row, user);
    const byLink = link !== null && entryClaimMatches(link, row);
    if (row.athleteUserId === user.id) return "already-yours" as const;
    if (!byEmail && !byLink) return opts.token ? "not-allowed" as const : "not-found" as const;
    if (row.athleteUserId) return "taken" as const;
    if (row.status !== "CONFIRMED" || row.detailsPending) return "not-allowed" as const;

    const already = await tx.registration.findFirst({
      where: { eventId: row.eventId, athleteUserId: user.id, status: "CONFIRMED" },
      select: { id: true },
    });
    if (already) return "duplicate" as const;

    const { count } = await tx.registration.updateMany({
      where: { id: row.id, athleteUserId: null },
      data: { athleteUserId: user.id },
    });
    return count === 1 ? "claimed" as const : "taken" as const;
  });
}

export async function unclaimEntry(
  opts: { registrationId: string; userId: string },
  db: Pick<typeof prisma, "registration"> = prisma,
): Promise<UnclaimOutcome> {
  const { count } = await db.registration.updateMany({
    where: { id: opts.registrationId, athleteUserId: opts.userId },
    data: { athleteUserId: null },
  });
  return count === 1 ? "removed" : "not-found";
}
