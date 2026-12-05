const FORMAL_COUNTRY = /\bCommonwealth of Australia\b/g;

export function tidyPlaceLabel(label: string): string {
  return label.replace(FORMAL_COUNTRY, "Australia");
}
