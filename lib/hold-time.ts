/**
 * Countdown arithmetic for a checkout hold (#639). Browser-safe: the page
 * imports it, so it must not pull in the database or Stripe.
 */

/** Whole seconds from `now` until `deadline` (both epoch ms), never negative. */
export function secondsUntil(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** "14:05" for 845 seconds. */
export function formatHoldTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * When the hold runs out, on this device's clock. The server sends seconds
 * left rather than a timestamp, so a wrong clock on the device does not matter.
 */
export function holdDeadlineFrom(holdSeconds: unknown, now: number): number | null {
  return typeof holdSeconds === "number" && Number.isFinite(holdSeconds) && holdSeconds > 0
    ? now + holdSeconds * 1000
    : null;
}
