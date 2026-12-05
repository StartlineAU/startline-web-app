import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { format, parseISO, isAfter, isBefore, startOfDay, addMonths, endOfMonth } from "date-fns";
import type { UserEvent, FilterState, SortOption, ExperienceLevel } from "@/types";
import { eventDistance } from "@/lib/distance";
import { ticketFormatLabel } from "@/lib/team-tickets";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatEventDate(dateString: string): string {
  return format(parseISO(dateString), "EEEE, d MMMM yyyy");
}

export function formatShortDate(dateString: string): string {
  return format(parseISO(dateString), "d MMM");
}

export function formatLongDate(dateString: string): string {
  return format(parseISO(dateString), "d MMMM yyyy");
}

export function formatTime(timeString: string): string {
  const [hours, minutes] = timeString.split(":");
  const hour = parseInt(hours, 10);
  const ampm = hour >= 12 ? "PM" : "AM";
  const hour12 = hour % 12 || 12;
  return `${hour12}:${minutes} ${ampm}`;
}

export function formatCompetitionFormat(format: string, tickets?: unknown): string {
  const fromTickets = ticketFormatLabel(tickets);
  if (fromTickets) return fromTickets;
  if (format === "team") return "Team";
  if (format === "both") return "Individual & Team";
  return "Individual";
}

const LEVEL_LABELS: Record<string, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  extreme: "Extreme",
  open: "Open",
  beginner: "Beginner",
  elite: "Elite",
};

export function formatLevel(level: string): string {
  return LEVEL_LABELS[level.toLowerCase()] ?? "Open";
}

const DISCIPLINE_LABELS: Record<string, string> = {
  running: "Running",
  run_club: "Run Clubs",
  functional_fitness: "Functional Fitness",
  other: "Other",
};

export function formatDiscipline(discipline: string): string {
  const d = discipline.toLowerCase();
  if (DISCIPLINE_LABELS[d]) return DISCIPLINE_LABELS[d];
  return d
    .split(/[_\-\s]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function formatEventDateRange(start: string, end?: string): string {
  if (!end || end === start) return formatEventDate(start);
  const s = parseISO(start);
  const e = parseISO(end);
  if (format(s, "yyyy") !== format(e, "yyyy")) {
    return `${format(s, "d MMMM yyyy")} — ${format(e, "d MMMM yyyy")}`;
  }
  if (format(s, "MM") === format(e, "MM")) {
    return `${format(s, "d")}–${format(e, "d MMMM yyyy")}`;
  }
  return `${format(s, "d MMMM")} — ${format(e, "d MMMM yyyy")}`;
}

function isOnOrAfterToday(dateString: string, today: Date): boolean {
  const eventDate = parseISO(dateString);
  return isAfter(eventDate, today) ||
    format(eventDate, "yyyy-MM-dd") === format(today, "yyyy-MM-dd");
}

export function filterEvents(
  events: UserEvent[],
  filters: FilterState
): UserEvent[] {
  const today = startOfDay(new Date());

  return events.filter((event) => {
    const eventDate = startOfDay(parseISO(event.date));

    if (isBefore(eventDate, today)) return false;

    if (filters.types.length > 0 && !filters.types.includes(event.type)) return false;
    if (filters.states.length > 0 && !filters.states.includes(event.state)) return false;

    if (filters.formats.length > 0) {
      const compatible = filters.formats.some((f) => {
        if (f === "individual" && event.format === "team")      return false;
        if (f === "team"       && event.format === "individual") return false;
        return true;
      });
      if (!compatible) return false;
    }

    if (filters.levels.length > 0 && !filters.levels.includes(event.level as ExperienceLevel)) return false;

    if (filters.priceRange && event.fromPrice !== null) {
      const [min, max] = filters.priceRange;
      if (event.fromPrice < min || event.fromPrice > max) return false;
    }

    if (filters.dateRange === "this-month") {
      if (isAfter(eventDate, endOfMonth(today))) return false;
    } else if (filters.dateRange === "next-3") {
      if (isAfter(eventDate, addMonths(today, 3))) return false;
    }

    if (filters.searchQuery) {
      const q = filters.searchQuery.toLowerCase();
      const matches =
        event.title.toLowerCase().includes(q) ||
        event.location.toLowerCase().includes(q) ||
        event.city.toLowerCase().includes(q) ||
        (event.organizer?.toLowerCase().includes(q) ?? false) ||
        (event.categories?.some((c) => c.toLowerCase().includes(q)) ?? false);
      if (!matches) return false;
    }

    if (filters.originLat != null && filters.originLng != null && filters.maxDistance != null) {
      const dist = eventDistance({ lat: filters.originLat, lng: filters.originLng }, event);
      if (dist === null || dist > filters.maxDistance) return false;
    }

    return true;
  });
}

function byId(a: UserEvent, b: UserEvent): number {
  return (a.id ?? "").localeCompare(b.id ?? "");
}

export function sortEventsByDate(events: UserEvent[]): UserEvent[] {
  return [...events].sort(
    (a, b) => parseISO(a.date).getTime() - parseISO(b.date).getTime() || byId(a, b)
  );
}

export function sortEvents(events: UserEvent[], sortBy: SortOption): UserEvent[] {
  switch (sortBy) {
    case "price-asc":
      return [...events].sort((a, b) => (a.fromPrice ?? Infinity) - (b.fromPrice ?? Infinity) || byId(a, b));
    case "price-desc":
      return [...events].sort((a, b) => (b.fromPrice ?? -Infinity) - (a.fromPrice ?? -Infinity) || byId(a, b));
    case "popular":
      return [...events].sort((a, b) => b.registrationCount - a.registrationCount || byId(a, b));
    case "date":
    default:
      return sortEventsByDate(events);
  }
}

export function getUpcomingEvents(events: UserEvent[], limit = 10): UserEvent[] {
  const today = startOfDay(new Date());
  const upcoming = events.filter((e) => isOnOrAfterToday(e.date, today));
  return sortEventsByDate(upcoming).slice(0, limit);
}

export function getPastEvents(events: UserEvent[], limit = 20): UserEvent[] {
  const today = startOfDay(new Date());
  const past = events.filter((e) => isBefore(startOfDay(parseISO(e.date)), today));
  return [...past]
    .sort((a, b) => parseISO(b.date).getTime() - parseISO(a.date).getTime())
    .slice(0, limit);
}

export function getTotalUpcomingEvents(events: UserEvent[]): number {
  const today = startOfDay(new Date());
  return events.filter((e) => isOnOrAfterToday(e.date, today)).length;
}

export function stripHtml(html: string): string {
  let text = "";
  let cursor = 0;

  while (cursor < html.length) {
    const tagStart = html.indexOf("<", cursor);
    if (tagStart === -1) {
      text += html.slice(cursor);
      break;
    }

    const tagEnd = html.indexOf(">", tagStart + 1);
    if (tagEnd === -1) {
      text += html.slice(cursor);
      break;
    }

    text += html.slice(cursor, tagStart) + " ";
    cursor = tagEnd + 1;
  }

  let withoutEntities = "";
  cursor = 0;

  while (cursor < text.length) {
    const amp = text.indexOf("&", cursor);
    if (amp === -1) {
      withoutEntities += text.slice(cursor);
      break;
    }

    const semicolon = text.indexOf(";", amp + 1);
    if (semicolon === -1) {
      withoutEntities += text.slice(cursor);
      break;
    }

    const entity = text.slice(amp + 1, semicolon);
    if (!entity || /\s/.test(entity)) {
      withoutEntities += text.slice(cursor, amp + 1);
      cursor = amp + 1;
      continue;
    }

    withoutEntities += text.slice(cursor, amp) + " ";
    cursor = semicolon + 1;
  }

  return withoutEntities.replace(/\s+/g, " ").trim();
}

export function truncateTitle(title: string, maxLength = 28): string {
  if (title.length <= maxLength) return title;
  return title.slice(0, maxLength).trimEnd() + "…";
}
