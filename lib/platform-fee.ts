export const PLATFORM_FEE_PERCENT = 0.0395;
export const PLATFORM_FEE_FIXED_CENTS = 145;

export const STRIPE_FEE_PERCENT = 0.0175;
export const STRIPE_FEE_FIXED_CENTS = 30;

export function calculatePlatformFee(amountCents: number): number {
  if (amountCents <= 0) return 0;
  return Math.round(amountCents * PLATFORM_FEE_PERCENT) + PLATFORM_FEE_FIXED_CENTS;
}

export function calculateTotalWithFee(amountCents: number, feeStructure: string): {
  totalCents: number;
  platformFeeCents: number;
} {
  const fee = calculatePlatformFee(amountCents);
  if (feeStructure === "athlete") {
    return { totalCents: amountCents + fee, platformFeeCents: fee };
  }
  return { totalCents: amountCents, platformFeeCents: fee };
}

export function estimateStripeFeeCents(chargedCents: number): number {
  if (chargedCents <= 0) return 0;
  return Math.round(chargedCents * STRIPE_FEE_PERCENT) + STRIPE_FEE_FIXED_CENTS;
}

export function applicationFeeCents(
  totalCents: number,
  platformFeeCents: number,
  stripeFeeCents: number,
): number {
  return Math.max(0, Math.min(totalCents, platformFeeCents + stripeFeeCents));
}

export type TicketFeeBreakdown = {
  athletePaysCents: number;
  platformFeeCents: number;
  stripeFeeCents: number;
  organiserReceivesCents: number;
};

export function ticketFeeBreakdown(priceCents: number, feeStructure: string, people = 1): TicketFeeBreakdown {
  const each = calculateTotalWithFee(priceCents, feeStructure);
  const totalCents = each.totalCents * people;
  const platformFeeCents = each.platformFeeCents * people;
  const stripeFeeCents = estimateStripeFeeCents(totalCents);
  const appFee = applicationFeeCents(totalCents, platformFeeCents, stripeFeeCents);
  return {
    athletePaysCents: totalCents,
    platformFeeCents,
    stripeFeeCents,
    organiserReceivesCents: Math.max(0, totalCents - appFee),
  };
}

export interface FeeSnapshot {
  amountCents: number;
  platformFeeCents: number;
  stripeFeeCents?: number;
  feeStructure: string;
}

export function entryOrganiserNetCents(entry: FeeSnapshot): number {
  const bookingFee = entry.feeStructure === "athlete" ? 0 : entry.platformFeeCents;
  return Math.max(0, entry.amountCents - bookingFee - (entry.stripeFeeCents ?? 0));
}

export function allocateStripeFeeCents(orderFeeCents: number, chargedCents: number[]): number[] {
  const total = chargedCents.reduce((sum, c) => sum + Math.max(0, c), 0);
  if (orderFeeCents <= 0 || total <= 0) return chargedCents.map(() => 0);
  const parts = chargedCents.map((c) => Math.floor((orderFeeCents * Math.max(0, c)) / total));
  const remainder = orderFeeCents - parts.reduce((sum, p) => sum + p, 0);
  const first = chargedCents.findIndex((c) => c > 0);
  parts[first] += remainder;
  return parts;
}
