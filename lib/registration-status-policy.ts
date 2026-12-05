import type { RegistrationStatus } from "@prisma/client";


export type EntryForStatusChange = {
  status: RegistrationStatus;
  amountCents: number;
  platformFeeCents: number;
  stripePaymentIntentId: string | null;
};

export type StatusChangeDecision =
  | { ok: true; change: false }
  | { ok: true; change: true; reinstating: boolean }
  | { ok: false; error: string };

export const USE_REMOVE_ERROR =
  "To take someone out of the event, use Remove from event. It tells the athlete and frees their place.";

export const REMOVED_STATUS_ERROR = "This athlete was removed from the event. Removal can't be undone.";

export const PAID_STATUS_ERROR =
  "Paid entries change status only through a refund. The athlete requests it from their activity, and Startline processes it.";

export function isFreeEntry(entry: Omit<EntryForStatusChange, "status">): boolean {
  return entry.amountCents === 0 && entry.platformFeeCents === 0 && !entry.stripePaymentIntentId;
}

export function organiserStatusChange(
  entry: EntryForStatusChange,
  next: RegistrationStatus,
): StatusChangeDecision {
  if (next === entry.status) return { ok: true, change: false };

  if (entry.status === "REMOVED") return { ok: false, error: REMOVED_STATUS_ERROR };
  if (next === "REMOVED" || next === "CANCELLED") return { ok: false, error: USE_REMOVE_ERROR };

  if (!isFreeEntry(entry)) return { ok: false, error: PAID_STATUS_ERROR };

  if (entry.status === "CANCELLED" && next === "CONFIRMED") {
    return { ok: true, change: true, reinstating: true };
  }
  return { ok: false, error: "A free entry can only be reinstated." };
}
