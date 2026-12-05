
import { teamSizeOf } from "@/lib/team-tickets";

export interface CapacityWave {
  label: string;
  qty?: number;
  teamSize?: unknown;
}

export interface CapacityCheckInput {
  cap: number | null;
  confirmedTotal: number;
  requestedTotal: number;
  waves: CapacityWave[];
  usedLabels: string[];
  confirmedByWave: Record<string, number>;
  requestedByWave: Record<string, number>;
}

export function getCapacityError(input: CapacityCheckInput): string | null {
  const { cap, confirmedTotal, requestedTotal, waves, usedLabels, confirmedByWave, requestedByWave } = input;

  if (cap != null && confirmedTotal + requestedTotal > cap) {
    const remaining = Math.max(0, cap - confirmedTotal);
    return remaining === 0
      ? "This event is sold out."
      : `Only ${remaining} spot${remaining === 1 ? "" : "s"} left for this event.`;
  }

  for (const wave of waves) {
    if (typeof wave.qty !== "number" || !usedLabels.includes(wave.label)) continue;
    const already = confirmedByWave[wave.label] ?? 0;
    const requested = requestedByWave[wave.label] ?? 0;
    if (already + requested > wave.qty) {
      const remaining = Math.max(0, wave.qty - already);
      const unit = teamSizeOf(wave) ? "team" : "ticket";
      return remaining === 0
        ? `"${wave.label}" is sold out.`
        : `Only ${remaining} "${wave.label}" ${unit}${remaining === 1 ? "" : "s"} left.`;
    }
  }

  return null;
}

export function hasCappedWave(waves: CapacityWave[], usedLabels: string[]): boolean {
  return waves.some((w) => typeof w.qty === "number" && usedLabels.includes(w.label));
}
