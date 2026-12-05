/**
 * Browser side of /api/checkout/status (#569). After the athlete confirms the
 * card, the payment is only authorised: the entry is saved and the card
 * captured a moment later on the server. This waits for that outcome instead of
 * assuming the place is secured.
 */

export type EntryOutcome =
  | { state: "confirmed" }
  | { state: "not_confirmed"; charged: boolean; message: string }
  /** Still waiting when we stopped looking. The athlete is emailed either way. */
  | { state: "timeout" };

export const STILL_CONFIRMING_MESSAGE =
  "We're still confirming your place. You'll get an email within a few minutes: either your confirmation, or a note that you haven't been charged.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForEntry(
  clientSecret: string,
  { timeoutMs = 60_000, intervalMs = 1_500, signal }: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<EntryOutcome> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) break;
    try {
      const res = await fetch("/api/checkout/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientSecret }),
        signal,
      });
      if (res.ok) {
        const body = (await res.json()) as { state?: string; charged?: boolean; message?: string };
        if (body.state === "confirmed") return { state: "confirmed" };
        if (body.state === "not_confirmed") {
          return { state: "not_confirmed", charged: Boolean(body.charged), message: body.message ?? "" };
        }
      }
      // pending, a rate limit or a server hiccup: look again shortly.
    } catch {
      if (signal?.aborted) break;
    }
    await sleep(intervalMs);
  }
  return { state: "timeout" };
}
