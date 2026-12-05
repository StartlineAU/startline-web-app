import type { EventChangeKind, EventChangeSource, EventStatus, Prisma } from "@prisma/client";


export interface EventFieldChange {
  field: string;
  label: string;
  from: unknown;
  to: unknown;
  material: boolean;
}

export const LOGGED_EVENT_FIELDS = [
  "title", "discipline", "format", "level", "categories", "cap", "minAge",
  "eventDate", "endDate", "startTime", "endTime",
  "venue", "address", "city", "state", "latitude", "longitude",
  "waves", "refundTiers", "refundPolicy", "registrationType", "feeStructure", "registrationUrl",
  "description", "inclusions", "extras", "activations", "accessibilityInfo",
  "coverImageUrl", "informationPdfs", "photos",
] as const;

export type LoggedEventField = (typeof LOGGED_EVENT_FIELDS)[number];

export const MATERIAL_FIELD_GROUPS = {
  "date and time": ["eventDate", "endDate", "startTime", "endTime"],
  location: ["venue", "address", "city", "state"],
  "event type": ["discipline"],
} as const satisfies Record<string, readonly LoggedEventField[]>;

const MATERIAL_FIELDS = new Set<string>(Object.values(MATERIAL_FIELD_GROUPS).flat());

export function isMaterialField(field: string): boolean {
  return MATERIAL_FIELDS.has(field);
}

export const EVENT_FIELD_LABELS: Record<LoggedEventField, string> = {
  title: "Title",
  discipline: "Discipline",
  format: "Format",
  level: "Intensity level",
  categories: "Divisions",
  cap: "Participant cap",
  minAge: "Minimum age",
  eventDate: "Start date",
  endDate: "End date",
  startTime: "Start time",
  endTime: "Cut-off time",
  venue: "Venue",
  address: "Address",
  city: "City",
  state: "State",
  latitude: "Map latitude",
  longitude: "Map longitude",
  waves: "Ticket categories",
  refundTiers: "Refund rules",
  refundPolicy: "Refund notes",
  registrationType: "Registration platform",
  feeStructure: "Booking fee paid by",
  registrationUrl: "External registration link",
  description: "Description",
  inclusions: "Inclusions",
  extras: "Prize money",
  activations: "Activations",
  accessibilityInfo: "Accessibility",
  coverImageUrl: "Cover image",
  informationPdfs: "Information PDFs",
  photos: "Gallery photos",
};

function isBlank(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function comparable(field: string, value: unknown): string {
  if (isBlank(value)) return "∅";
  if (typeof value === "string") {
    const trimmed = value.trim();
    return isMaterialField(field) ? trimmed.replace(/\s+/g, " ").toLowerCase() : trimmed;
  }
  return stableStringify(value);
}

function stored(value: unknown): unknown {
  if (isBlank(value)) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function diffEventFields(
  before: Record<string, unknown>,
  next: Record<string, unknown>,
): EventFieldChange[] {
  const changes: EventFieldChange[] = [];
  for (const field of LOGGED_EVENT_FIELDS) {
    if (!(field in next) || next[field] === undefined) continue;
    if (comparable(field, before[field]) === comparable(field, next[field])) continue;
    changes.push({
      field,
      label: EVENT_FIELD_LABELS[field],
      from: stored(before[field]),
      to: stored(next[field]),
      material: isMaterialField(field),
    });
  }
  return changes;
}

export function baselineChanges(event: Record<string, unknown>): EventFieldChange[] {
  const changes: EventFieldChange[] = [];
  for (const field of LOGGED_EVENT_FIELDS) {
    if (isBlank(event[field])) continue;
    changes.push({
      field,
      label: EVENT_FIELD_LABELS[field],
      from: null,
      to: stored(event[field]),
      material: isMaterialField(field),
    });
  }
  return changes;
}

export function materialChanges(changes: EventFieldChange[]): EventFieldChange[] {
  return changes.filter((c) => c.material);
}

export function materialGroupsChanged(changes: EventFieldChange[]): string[] {
  const fields = new Set(changes.filter((c) => c.material).map((c) => c.field));
  return Object.entries(MATERIAL_FIELD_GROUPS)
    .filter(([, group]) => group.some((f) => fields.has(f)))
    .map(([name]) => name);
}

export interface RecordEventChangeInput {
  id?: string;
  eventId: string;
  eventTitle: string;
  source: EventChangeSource;
  kind: EventChangeKind;
  changedById?: string | null;
  changedByEmail?: string | null;
  organiserVerified: boolean;
  statusAtChange: EventStatus;
  changes: EventFieldChange[];
}

export async function recordEventChange(
  tx: Prisma.TransactionClient,
  input: RecordEventChangeInput,
) {
  return tx.eventChange.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      eventId: input.eventId,
      eventTitle: input.eventTitle,
      source: input.source,
      kind: input.kind,
      changedById: input.changedById ?? null,
      changedByEmail: input.changedByEmail ?? null,
      organiserVerified: input.organiserVerified,
      statusAtChange: input.statusAtChange,
      changes: input.changes as unknown as Prisma.InputJsonValue,
      material: input.changes.some((c) => c.material),
    },
    select: { id: true },
  });
}

export function describeChangeValue(field: string, value: unknown): string {
  if (isBlank(value)) return "(none)";
  if (field === "waves" && Array.isArray(value)) {
    return value
      .map((w) => {
        const tier = w as { label?: string; price?: string | number };
        const price = tier.price === undefined || tier.price === "" ? "" : ` $${tier.price}`;
        return `${tier.label || "Ticket"}${price}`;
      })
      .join(", ");
  }
  if (field === "refundTiers" && Array.isArray(value)) {
    return value
      .map((t) => {
        const tier = t as { daysBefore?: number; percent?: number };
        return `${tier.percent ?? 0}% up to ${tier.daysBefore ?? 0} days before`;
      })
      .join("; ");
  }
  if (field === "photos" && Array.isArray(value)) return `${value.length} photo${value.length === 1 ? "" : "s"}`;
  if (field === "informationPdfs" && Array.isArray(value)) return `${value.length} PDF${value.length === 1 ? "" : "s"}`;
  if (field === "description" && typeof value === "string") {
    const text = value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return text.length > 140 ? `${text.slice(0, 140)}…` : text;
  }
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" ? v : stableStringify(v))).join(", ");
  if (typeof value === "object") return stableStringify(value);
  return String(value);
}

export async function ensureBaseline(
  tx: Prisma.TransactionClient,
  event: { id: string; title: string; status: EventStatus } & Record<string, unknown>,
  organiserVerified: boolean,
): Promise<void> {
  const logged = await tx.eventChange.findFirst({ where: { eventId: event.id }, select: { id: true } });
  if (logged) return;
  await recordEventChange(tx, {
    eventId: event.id,
    eventTitle: event.title,
    source: "SYSTEM",
    kind: "BASELINE",
    organiserVerified,
    statusAtChange: event.status,
    changes: baselineChanges(event),
  });
}

export interface EventChangeHistoryEntry {
  id: string;
  kind: EventChangeKind;
  source: EventChangeSource;
  changedBy: string;
  createdAt: string;
  statusAtChange: EventStatus;
  material: boolean;
  lines: { field: string; label: string; from: string; to: string; material: boolean }[];
}

export function serializeEventChange(
  row: {
    id: string; kind: EventChangeKind; source: EventChangeSource; changedByEmail: string | null;
    createdAt: Date; statusAtChange: EventStatus; material: boolean; changes: unknown;
  },
  audience: "organiser" | "admin",
): EventChangeHistoryEntry {
  const changedBy =
    row.source === "SYSTEM"
      ? "Startline (details on record before change logging began)"
      : row.source === "ADMIN" && audience === "organiser"
        ? "Startline"
        : row.changedByEmail ?? (row.source === "ADMIN" ? "Startline admin" : "Organiser");
  const changes = Array.isArray(row.changes) ? (row.changes as EventFieldChange[]) : [];
  return {
    id: row.id,
    kind: row.kind,
    source: row.source,
    changedBy,
    createdAt: row.createdAt.toISOString(),
    statusAtChange: row.statusAtChange,
    material: row.material,
    lines: changes.map((c) => ({
      field: c.field,
      label: c.label,
      from: describeChangeValue(c.field, c.from),
      to: describeChangeValue(c.field, c.to),
      material: c.material,
    })),
  };
}

export const EVENT_CHANGE_HISTORY_ORDER = [
  { createdAt: "desc" as const },
  { kind: "desc" as const },
];
