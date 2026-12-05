
import { isValidTeamName, TEAM_NAME_HINT } from "@/lib/text-input-rules";

export const MIN_TEAM_SIZE = 2;
export const MAX_TEAM_SIZE = 10;
export const MAX_TEAM_NAME_LENGTH = 60;

export const TEAM_HELD_STATUSES = ["CONFIRMED", "REFUND_REQUESTED"] as ("CONFIRMED" | "REFUND_REQUESTED")[];

export function holdsTeamPlace(status: string): boolean {
  return (TEAM_HELD_STATUSES as string[]).includes(status);
}

export interface TeamTierLike {
  label: string;
  qty?: number;
  teamSize?: unknown;
}

export function teamSizeOf(wave: { teamSize?: unknown } | null | undefined): number | null {
  const raw = wave?.teamSize;
  const n = typeof raw === "string" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isInteger(n)) return null;
  if (n < MIN_TEAM_SIZE || n > MAX_TEAM_SIZE) return null;
  return n;
}

export function peoplePerUnit(wave: { teamSize?: unknown } | null | undefined): number {
  return teamSizeOf(wave) ?? 1;
}

export function teamSizeLabel(size: number): string {
  return size === 2 ? "Pairs" : `Teams of ${size}`;
}

export interface TeamOrderEntry {
  waveLabel: string | null;
  team?: number;
  pending?: boolean;
}

export interface OrderTeam {
  index: number;
  name: string;
  waveLabel: string;
  size: number;
  members: number[];
}

export type OrderTeamsResult = { teams: OrderTeam[] } | { error: string };

export function normaliseTeamName(name: unknown): string {
  return typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
}

export function teamNameError(name: string): string | null {
  if (!name) return "Give the team a name.";
  if (name.length > MAX_TEAM_NAME_LENGTH) return `Team names can be at most ${MAX_TEAM_NAME_LENGTH} characters.`;
  if (!isValidTeamName(name)) return TEAM_NAME_HINT;
  return null;
}

export function groupOrderTeams(
  entries: TeamOrderEntry[],
  waves: TeamTierLike[],
  teamNames: unknown[],
): OrderTeamsResult {
  const sizeByLabel = new Map(waves.map((w) => [w.label, teamSizeOf(w)]));
  const teams = new Map<number, OrderTeam>();

  for (let i = 0; i < entries.length; i++) {
    const { waveLabel, team, pending } = entries[i];
    const size = waveLabel ? sizeByLabel.get(waveLabel) ?? null : null;
    if (size == null) {
      if (team != null) return { error: "An individual ticket cannot belong to a team." };
      if (pending) return { error: "Every individual ticket needs the athlete's details." };
      continue;
    }
    if (team == null || !Number.isInteger(team) || team < 0 || team >= teamNames.length) {
      return { error: `Every member of a "${waveLabel}" team needs a team.` };
    }
    const existing = teams.get(team);
    if (existing) {
      if (existing.waveLabel !== waveLabel) {
        return { error: "Every member of a team must be on the same ticket." };
      }
      existing.members.push(i);
    } else {
      if (pending) return { error: "Each team's first member needs their details at checkout." };
      teams.set(team, {
        index: team,
        name: normaliseTeamName(teamNames[team]),
        waveLabel: waveLabel as string,
        size,
        members: [i],
      });
    }
  }

  if (teams.size !== teamNames.length) {
    return { error: "Every team in the order needs members." };
  }

  const seen = new Set<string>();
  const ordered = [...teams.values()].sort((a, b) => a.index - b.index);
  for (const team of ordered) {
    if (!team.name) return { error: "Every team needs a name." };
    const nameError = teamNameError(team.name);
    if (nameError) return { error: nameError };
    const key = team.name.toLowerCase();
    if (seen.has(key)) return { error: `Two teams in this order are called "${team.name}".` };
    seen.add(key);
    if (team.members.length !== team.size) {
      return {
        error: `"${team.name}" needs exactly ${team.size} members (it has ${team.members.length}).`,
      };
    }
  }

  return { teams: ordered };
}

export function requestedUnitsByWave(entries: TeamOrderEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  const teamsSeen = new Set<string>();
  for (const { waveLabel, team } of entries) {
    if (!waveLabel) continue;
    if (team != null) {
      const key = `${waveLabel}\u0000${team}`;
      if (teamsSeen.has(key)) continue;
      teamsSeen.add(key);
    }
    counts[waveLabel] = (counts[waveLabel] ?? 0) + 1;
  }
  return counts;
}

export interface ConfirmedGroupRow {
  waveLabel: string | null;
  teamId: string | null;
  _count: { _all: number };
}

export function confirmedUnitsByWave(rows: ConfirmedGroupRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (!row.waveLabel) continue;
    counts[row.waveLabel] = (counts[row.waveLabel] ?? 0) + (row.teamId ? 1 : row._count._all);
  }
  return counts;
}

export function teamTierChangeError(opts: {
  previousWaves: unknown;
  nextWaves: unknown;
  nextFormat?: string | null;
  labelsWithEntries: Iterable<string>;
}): string | null {
  const sizes = (waves: unknown) => {
    const out = new Map<string, number | null>();
    if (!Array.isArray(waves)) return out;
    for (const w of waves) {
      if (w && typeof w === "object" && typeof (w as { label?: unknown }).label === "string") {
        out.set((w as { label: string }).label, teamSizeOf(w as { teamSize?: unknown }));
      }
    }
    return out;
  };
  const before = sizes(opts.previousWaves);
  const after = sizes(opts.nextWaves);

  for (const label of opts.labelsWithEntries) {
    if (!before.has(label) || !after.has(label)) continue;
    const was = before.get(label) ?? null;
    const now = after.get(label) ?? null;
    if (was === now) continue;
    const describe = (n: number | null) => (n ? `teams of ${n}` : "individual");
    return `"${label}" already has entries as ${describe(was)}, so it cannot change to ${describe(now)}. Add a new ticket instead.`;
  }

  if (opts.nextFormat === "individual" && [...after.values()].some((n) => n !== null)) {
    return "An individual event cannot sell team tickets. Change the format to Team or Individual & Team, or remove the team size.";
  }
  return null;
}

export function pendingMemberNumbers(teams: OrderTeam[], pending: (index: number) => boolean): Map<number, number> {
  const out = new Map<number, number>();
  for (const team of teams) {
    team.members.forEach((index, position) => {
      if (pending(index)) out.set(index, position + 1);
    });
  }
  return out;
}

export function pendingMemberName(memberNumber: number): string {
  return `Team member ${memberNumber}`;
}

export function formatFromTickets(waves: unknown): "individual" | "team" | "both" {
  const list = Array.isArray(waves) ? waves : [];
  const team = list.filter((w) => teamSizeOf(w as { teamSize?: unknown }) !== null).length;
  if (team === 0) return "individual";
  return team === list.length ? "team" : "both";
}

export function ticketFormatLabel(waves: unknown): string | null {
  const list = Array.isArray(waves) ? waves : [];
  if (list.length === 0) return null;
  const kinds = new Set<string>();
  for (const w of list) {
    const size = teamSizeOf(w as { teamSize?: unknown });
    kinds.add(size === null ? "Individual" : size === 2 ? "Pairs" : "Team");
  }
  const ordered = ["Individual", "Pairs", "Team"].filter((k) => kinds.has(k));
  return ordered.length === 1
    ? ordered[0]
    : `${ordered.slice(0, -1).join(", ")} & ${ordered[ordered.length - 1]}`;
}

export function withTicketFormat<T extends { waves?: unknown; format?: string | null }>(data: T): T {
  return Array.isArray(data.waves) && data.waves.length > 0
    ? { ...data, format: formatFromTickets(data.waves) }
    : data;
}
