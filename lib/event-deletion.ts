import prisma from "@/lib/prisma";

export const EVENT_HAS_ENTRIES_ERROR =
  "This event has taken entries, so its records have to be kept and it can't be deleted. Cancel it instead: every athlete is refunded everything they paid.";

export async function eventIdsWithEntries(eventIds: string[]): Promise<Set<string>> {
  if (eventIds.length === 0) return new Set();
  const rows = await prisma.registration.groupBy({
    by: ["eventId"],
    where: { eventId: { in: eventIds } },
  });
  return new Set(rows.map((row) => row.eventId));
}

export function isForeignKeyViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2003"
  );
}
