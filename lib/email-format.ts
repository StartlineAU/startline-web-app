import { format, parseISO } from "date-fns";
import { formatTime } from "@/lib/utils";


const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HH_MM = /^\d{1,2}:\d{2}$/;

export function formatEmailDate(value: string): string;
export function formatEmailDate(value: string | null | undefined): string | null;
export function formatEmailDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  return ISO_DATE.test(v) ? format(parseISO(v), "EEE, d MMM yyyy") : v;
}

export function formatEmailTime(value: string): string;
export function formatEmailTime(value: string | null | undefined): string | null;
export function formatEmailTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  return HH_MM.test(v) ? formatTime(v) : v;
}

const calendarStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function googleCalendarUrl(event: {
  title: string;
  startsAtUtc?: Date | string | null;
  endsAtUtc?: Date | string | null;
  location?: string;
  details?: string;
}): string | null {
  if (!event.startsAtUtc) return null;
  const start = new Date(event.startsAtUtc);
  if (Number.isNaN(start.getTime())) return null;
  const endRaw = event.endsAtUtc ? new Date(event.endsAtUtc) : null;
  const end = endRaw && !Number.isNaN(endRaw.getTime()) && endRaw > start
    ? endRaw
    : new Date(start.getTime() + 60 * 60 * 1000);

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${calendarStamp(start)}/${calendarStamp(end)}`,
  });
  if (event.location) params.set("location", event.location);
  if (event.details) params.set("details", event.details);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
