
export const REMOVAL_REASONS = [
  "NO_SHOW_BRIEFING",
  "CODE_OF_CONDUCT",
  "INELIGIBLE",
  "DUPLICATE",
  "OTHER",
] as const;

export type RemovalReasonValue = (typeof REMOVAL_REASONS)[number];

export const REMOVAL_REASON_LABEL: Record<RemovalReasonValue, string> = {
  NO_SHOW_BRIEFING: "No-show to a required briefing",
  CODE_OF_CONDUCT: "Code of conduct",
  INELIGIBLE: "Ineligible (age, category, medical)",
  DUPLICATE: "Duplicate entry",
  OTHER: "Other",
};

export function refundOptional(reason: RemovalReasonValue): boolean {
  return reason === "CODE_OF_CONDUCT";
}

export function noteRequired(reason: RemovalReasonValue): boolean {
  return reason === "OTHER";
}

export const REMOVAL_NOTE_MAX = 1000;
