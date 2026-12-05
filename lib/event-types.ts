export interface PublicWave {
  label: string;
  date?: string;
  price?: string;
  qty?: number;
  closes?: string;
  startTime?: string;
  teamSize?: number;
}

export interface InformationPdf {
  url: string;
  label: string | null;
  name: string | null;
}

export function normaliseInformationPdfs(value: unknown): InformationPdf[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
    .map((p) => ({
      url: typeof p.url === "string" ? p.url : "",
      label: typeof p.label === "string" ? p.label : null,
      name: typeof p.name === "string" ? p.name : null,
    }))
    .filter((p) => p.url.length > 0);
}

export interface PublicEvent {
  id: string;
  slug: string | null;
  title: string;
  discipline: string;
  description: string | null;
  eventDate: string;
  endDate: string | null;
  startTime: string;
  endTime: string;
  status: string;
  timeZone: string;
  startsAtUtc: Date | string | null;
  endsAtUtc: Date | string | null;
  venue: string;
  address: string | null;
  city: string;
  state: string;
  latitude: number | null;
  longitude: number | null;
  format: string;
  level: string;
  categories: unknown;
  cap: number | null;
  minAge: number | null;
  waves: unknown;
  extras: string | null;
  refundPolicy: string | null;
  refundTiers: unknown;
  coverImageUrl: string | null;
  coverPosition: string | null;
  photos: string[];
  informationPdfs: InformationPdf[];
  registrationType: string;
  registrationUrl: string | null;
  feeStructure: string;
  fromPrice: number | null;
  registrationCount: number;
  organiserId: string;
  organiser: {
    id: string;
    orgName: string | null;
    logoUrl: string | null;
    stripeOnboardingComplete: boolean;
    rating?: { average: number; count: number } | null;
  };
}

export function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function waveIsOpen(wave: PublicWave, today = todayIso()): boolean {
  const closes = wave?.closes || wave?.date;
  return !closes || closes >= today;
}

export function isFreeEvent(waves: unknown): boolean {
  if (!Array.isArray(waves) || waves.length === 0) return false;
  return (waves as PublicWave[]).every((w) => parseFloat(w?.price ?? "") === 0);
}

export function lowestPrice(waves: unknown): number | null {
  if (!Array.isArray(waves)) return null;
  const all = waves as PublicWave[];
  const today = todayIso();
  const open = all.filter((w) => waveIsOpen(w, today));
  const prices = (open.length ? open : all)
    .map((w) => parseFloat(w?.price ?? ""))
    .filter((n) => Number.isFinite(n));
  return prices.length ? Math.min(...prices) : null;
}
