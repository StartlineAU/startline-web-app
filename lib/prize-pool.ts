export interface PrizePool {
  amount: string;
  details: string;
}

const PREFIX    = "Prize pool: ";
const SEPARATOR = " — ";

export function normalisePrizeAmount(raw: string): string {
  return raw.trim().replace(/^(A\$|\$)\s*/i, "");
}

export function encodePrizePool(amount: string, details: string): string | null {
  const amt = normalisePrizeAmount(amount);
  if (!amt) return null;
  const det = details.trim().replace(/—/g, "-");
  return `${PREFIX}${amt}${det ? `${SEPARATOR}${det}` : ""}`;
}

export function parsePrizePool(extras: string | null | undefined): PrizePool | null {
  if (!extras?.startsWith(PREFIX)) return null;
  const rest = extras.slice(PREFIX.length);
  const sep = rest.indexOf(SEPARATOR);
  if (sep === -1) return { amount: rest.trim(), details: "" };
  return {
    amount: rest.slice(0, sep).trim(),
    details: rest.slice(sep + SEPARATOR.length).trim(),
  };
}
