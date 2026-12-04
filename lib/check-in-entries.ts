import { isOwnEntry } from "@/lib/own-entry";

/**
 * Check-in is per entry, not per person (#624).
 *
 * One athlete can legitimately hold two entries in the same event, for example
 * a solo place and a place in a team: they are racing twice, so each entry
 * checks in on its own. The only duplicate that is refused is the same entry
 * checking in a second time. Nothing here looks at the athlete's other entries
 * or compares email addresses across entries.
 */

export type CheckInEntryState = {
  status: string;
  detailsPending: boolean;
  checkedInAt: Date | string | null;
};

export type CheckInRefusal = "NOT_ACTIVE" | "DETAILS_PENDING" | "ALREADY_CHECKED_IN";

/** Why this one entry cannot be checked in now, or null when it can. */
export function entryCheckInRefusal(entry: CheckInEntryState): CheckInRefusal | null {
  if (entry.status !== "CONFIRMED") return "NOT_ACTIVE";
  // A team place nobody has been named on yet holds the buyer's email; it is
  // not anyone's attendance to confirm.
  if (entry.detailsPending) return "DETAILS_PENDING";
  if (entry.checkedInAt) return "ALREADY_CHECKED_IN";
  return null;
}

/**
 * Which entry a check-in was for, as the athlete and the organiser both see
 * it: the event option bought and, for a team place, the team. "10K · Team
 * Harbour Hounds", "Solo", or null when there is nothing to tell apart.
 */
export function entryCheckInLabel(entry: {
  ticketLabel: string | null | undefined;
  teamName: string | null | undefined;
}): string | null {
  const parts = [entry.ticketLabel?.trim(), entry.teamName?.trim() ? `Team ${entry.teamName.trim()}` : null]
    .filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

type SelfCheckInCandidate = CheckInEntryState & {
  id: string;
  athleteUserId: string | null;
  athleteEmail: string;
};

/**
 * The entries an athlete may check themselves in for: confirmed places that
 * are their own. A buyer who paid for someone else's place cannot confirm
 * that person's attendance; that athlete checks in on their own account, or
 * the organiser scans the place's ticket QR.
 */
export function selfCheckInEntries<T extends SelfCheckInCandidate>(
  rows: T[],
  account: { sub: string; email: string },
): T[] {
  return rows.filter((row) => row.status === "CONFIRMED" && isOwnEntry(row, account));
}

export type SelfCheckInPick<T> =
  | { entry: T }
  | { error: "NOT_FOUND" }
  /** Several entries and none named: the athlete chooses, nothing is guessed. */
  | { error: "CHOOSE_ENTRY" };

/**
 * The one entry a self check-in acts on. With an id it is that entry or
 * nothing. Without one it is the athlete's only entry; when they hold more
 * than one, picking for them would check in the wrong race, so they choose.
 */
export function pickSelfCheckInEntry<T extends { id: string }>(
  entries: T[],
  registrationId?: string | null,
): SelfCheckInPick<T> {
  if (registrationId) {
    const entry = entries.find((e) => e.id === registrationId);
    return entry ? { entry } : { error: "NOT_FOUND" };
  }
  if (entries.length === 0) return { error: "NOT_FOUND" };
  if (entries.length === 1) return { entry: entries[0] };
  return { error: "CHOOSE_ENTRY" };
}

/**
 * How many entries each athlete holds in a list, keyed by lower-cased email.
 * The organiser roster uses it to mark someone entered twice, so a second
 * check-in under the same email reads as a second race, not a mistake.
 */
export function entriesPerAthlete(rows: { email: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = row.email.trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
