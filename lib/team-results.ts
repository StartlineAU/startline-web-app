
export const TEAM_RESULT_FIELDS = [
  ["resultDistance", "distance"],
  ["resultTime", "time"],
  ["resultPlacement", "placement"],
] as const;

type ResultData = Record<string, unknown>;

export function pickTeamResult<T extends ResultData>(data: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [field] of TEAM_RESULT_FIELDS) {
    if (field in data) out[field as keyof T] = data[field] as T[keyof T];
  }
  return out;
}

export function findTeamResultConflict(
  updates: { id: string; data: ResultData }[],
  teammates: Map<string, string[]>,
): { registrationIds: [string, string]; field: string; label: string } | null {
  const seen = new Map<string, { id: string; value: unknown }>();
  for (const u of updates) {
    const members = teammates.get(u.id) ?? [u.id];
    if (members.length < 2) continue;
    const team = [...members].sort().join(",");
    for (const [field, label] of TEAM_RESULT_FIELDS) {
      if (!(field in u.data)) continue;
      const key = `${team}|${field}`;
      const value = u.data[field] ?? null;
      const prev = seen.get(key);
      if (prev && prev.id !== u.id && prev.value !== value) {
        return { registrationIds: [prev.id, u.id], field, label };
      }
      seen.set(key, { id: u.id, value });
    }
  }
  return null;
}
