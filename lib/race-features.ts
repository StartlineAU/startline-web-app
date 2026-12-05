
export const RACE_FEATURE_MODES = ["OFF", "PRIVATE", "SHARED"] as const;
export type RaceFeatureMode = (typeof RACE_FEATURE_MODES)[number];

export interface RaceFeatures {
  waveMode: RaceFeatureMode;
  bibMode: RaceFeatureMode;
}

export const RACE_FEATURES_SELECT = { waveMode: true, bibMode: true } as const;

type WaveFeature = Pick<RaceFeatures, "waveMode">;
type BibFeature = Pick<RaceFeatures, "bibMode">;

export const organiserSeesWaves = (e: WaveFeature) => e.waveMode !== "OFF";
export const organiserSeesBibs = (e: BibFeature) => e.bibMode !== "OFF";
export const athleteSeesWaves = (e: WaveFeature) => e.waveMode === "SHARED";
export const athleteSeesBibs = (e: BibFeature) => e.bibMode === "SHARED";

export function athleteRaceFields(
  event: RaceFeatures,
  reg: { startWaveLabel: string | null; bibNumber: string | null },
): { wave: string | null; bib: string | null } {
  return {
    wave: athleteSeesWaves(event) ? reg.startWaveLabel : null,
    bib: athleteSeesBibs(event) ? reg.bibNumber : null,
  };
}

export function raceDayReady(
  event: RaceFeatures,
  counts: { total: number; withWave: number; withBib: number; wavesConfigured: number },
): boolean {
  if (counts.total === 0) return false;
  if (!organiserSeesWaves(event) && !organiserSeesBibs(event)) return false;
  const wavesDone = !organiserSeesWaves(event) || (counts.wavesConfigured > 0 && counts.withWave === counts.total);
  const bibsDone = !organiserSeesBibs(event) || counts.withBib === counts.total;
  return wavesDone && bibsDone;
}
