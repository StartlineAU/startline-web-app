export function isDevDirectCharge(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.STRIPE_DEV_DIRECT_CHARGE === "true";
}
