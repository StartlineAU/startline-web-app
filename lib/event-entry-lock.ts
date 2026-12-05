import type { Prisma } from "@prisma/client";

export async function lockEventEntries(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`event-entries:${eventId}`}))`;
}
