
export function formatDivisionLabel(division: string): string {
  return division.replace(/\b(\d+(?:\.\d+)?)\s*K\b/gi, "$1km");
}

export function selectionLabel(disciplineLabel: string, division?: string | null): string {
  return division ? `${disciplineLabel} - ${formatDivisionLabel(division)}` : disciplineLabel;
}
