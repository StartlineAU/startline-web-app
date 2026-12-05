
const RACE_TIME = /^(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)(?:\.(\d{1,3}))?$/;

export function isValidRaceTime(input: string): boolean {
  return RACE_TIME.test(input.trim());
}

export function normaliseRaceTime(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const m = RACE_TIME.exec(raw);
  if (!m) return null;
  const [, hours, minutes, seconds, fraction] = m;
  const mm = hours ? minutes.padStart(2, "0") : minutes.replace(/^0(?=\d)/, "");
  const base = hours ? `${hours}:${mm}:${seconds}` : `${mm}:${seconds}`;
  return fraction ? `${base}.${fraction}` : base;
}

export function raceTimeToSeconds(input: string): number | null {
  const m = RACE_TIME.exec(input.trim());
  if (!m) return null;
  const [, hours, minutes, seconds, fraction] = m;
  const whole =
    (hours ? parseInt(hours, 10) : 0) * 3600 +
    parseInt(minutes, 10) * 60 +
    parseInt(seconds, 10);
  return fraction ? whole + Number(`0.${fraction}`) : whole;
}

export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

export function placementNumber(stored: string | null | undefined): number | null {
  const m = /^\s*(\d+)/.exec(stored ?? "");
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1 ? n : null;
}

export function normalisePlacement(input: string | null | undefined): string | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const n = parseInt(raw, 10);
    return n >= 1 ? ordinal(n) : null;
  }
  return raw;
}

export interface RaceTimeParts {
  hours: number;
  minutes: number;
  seconds: number;
}

export function raceTimeParts(stored: string | null | undefined): RaceTimeParts {
  const total = stored ? raceTimeToSeconds(stored) : null;
  if (total == null) return { hours: 0, minutes: 0, seconds: 0 };
  const whole = Math.floor(total);
  return { hours: Math.floor(whole / 3600), minutes: Math.floor((whole % 3600) / 60), seconds: whole % 60 };
}

export function raceTimeFromParts({ hours, minutes, seconds }: RaceTimeParts): string | null {
  if (hours === 0 && minutes === 0 && seconds === 0) return null;
  const ss = String(seconds).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}`
    : `${minutes}:${ss}`;
}
