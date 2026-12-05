import { eventUtcWindow, type EventTimeInput } from "./event-time";

export const CHECK_IN_OPENS_MINUTES_BEFORE = 60;

const LIVE_EVENT_STATUSES = new Set(["APPROVED", "IN_PROGRESS"]);

export type CheckInState = "before" | "open" | "closed" | "unavailable";

export const CHECK_IN_LEAD_OPTIONS = [60, 120, 24 * 60, 7 * 24 * 60] as const;
export type CheckInLeadMinutes = (typeof CHECK_IN_LEAD_OPTIONS)[number];

export interface CheckInWindowInput extends EventTimeInput {
  status?: string | null;
  startsAtUtc?: Date | string | null;
  endsAtUtc?: Date | string | null;
  checkInLeadMinutes?: number | null;
}

export interface CheckInWindow {
  state: CheckInState;
  opensAt: Date | null;
  closesAt: Date | null;
  custom: boolean;
  leadMinutes: number;
}

export function asDate(value: Date | string | null | undefined): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" && value.trim()) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

export function checkInWindow(
  event: CheckInWindowInput,
  now: Date = new Date(),
): CheckInWindow {
  const fallback = eventUtcWindow(event);
  const startsAt = asDate(event.startsAtUtc) ?? fallback.startsAtUtc;
  const closesAt = asDate(event.endsAtUtc) ?? fallback.endsAtUtc;
  const leadMinutes = effectiveLeadMinutes(event.checkInLeadMinutes);
  const custom = leadMinutes > CHECK_IN_OPENS_MINUTES_BEFORE;
  const opensAt = startsAt ? new Date(startsAt.getTime() - leadMinutes * 60 * 1000) : null;

  if (!opensAt || !closesAt) {
    return { state: "unavailable", opensAt, closesAt, custom: false, leadMinutes };
  }

  if (now >= closesAt) return { state: "closed", opensAt, closesAt, custom, leadMinutes };
  if (event.status && !LIVE_EVENT_STATUSES.has(event.status)) {
    return { state: "unavailable", opensAt, closesAt, custom, leadMinutes };
  }

  if (now < opensAt) return { state: "before", opensAt, closesAt, custom, leadMinutes };
  return { state: "open", opensAt, closesAt, custom, leadMinutes };
}

function effectiveLeadMinutes(stored: number | null | undefined): number {
  return typeof stored === "number" && Number.isFinite(stored) && stored > CHECK_IN_OPENS_MINUTES_BEFORE
    ? Math.round(stored)
    : CHECK_IN_OPENS_MINUTES_BEFORE;
}

export function checkInStartsAt(event: CheckInWindowInput): Date | null {
  return asDate(event.startsAtUtc) ?? eventUtcWindow(event).startsAtUtc;
}

export type CheckInOpeningChoice = "now" | "default" | CheckInLeadMinutes;

export function checkInLeadMinutesFor(
  choice: CheckInOpeningChoice,
  startsAt: Date,
  now: Date = new Date(),
): number | null {
  if (choice === "default") return null;
  const lead = choice === "now"
    ? Math.ceil((startsAt.getTime() - now.getTime()) / 60000)
    : choice;
  return lead > CHECK_IN_OPENS_MINUTES_BEFORE ? lead : null;
}

export function checkInWindowJson(window: CheckInWindow) {
  return {
    state: window.state,
    opensAt: window.opensAt?.toISOString() ?? null,
    closesAt: window.closesAt?.toISOString() ?? null,
    custom: window.custom,
    leadMinutes: window.leadMinutes,
  };
}
