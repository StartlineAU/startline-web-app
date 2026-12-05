import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { confirmPaidOrder } from "@/lib/paid-order-confirm";
import { reportCaught } from "@/lib/error-reporting";


export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000;

export const SWEEP_MAX_PER_RUN = 5;

export const SWEEP_TIME_BUDGET_MS = 10_000;

const SEARCH_PAGE_SIZE = 100;

export function sweepSearchQuery(now: Date): string {
  const cutoff = Math.floor((now.getTime() - SWEEP_MIN_AGE_MS) / 1000);
  return `status:'requires_capture' AND created<${cutoff}`;
}

export function selectSweepable(
  intents: Stripe.PaymentIntent[],
  now: Date,
  limit = SWEEP_MAX_PER_RUN,
): Stripe.PaymentIntent[] {
  const cutoff = (now.getTime() - SWEEP_MIN_AGE_MS) / 1000;
  return intents
    .filter((pi) =>
      pi.status === "requires_capture" &&
      pi.created < cutoff &&
      Boolean(pi.metadata?.eventId) &&
      Boolean(pi.metadata?.organiserId),
    )
    .sort((a, b) => a.created - b.created)
    .slice(0, limit);
}

export interface AuthorisationSweepResult {
  found: number;
  confirmed: string[];
  released: string[];
  skipped: string[];
  failed: string[];
  deferred: number;
}

export async function sweepUncapturedAuthorisations(
  now = new Date(),
  opts: { limit?: number; timeBudgetMs?: number; clock?: () => number } = {},
): Promise<AuthorisationSweepResult> {
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const budget = opts.timeBudgetMs ?? SWEEP_TIME_BUDGET_MS;

  const page = await getStripe().paymentIntents.search({
    query: sweepSearchQuery(now),
    limit: SEARCH_PAGE_SIZE,
  });
  const selected = selectSweepable(page.data, now, opts.limit ?? SWEEP_MAX_PER_RUN);
  const result: AuthorisationSweepResult = {
    found: page.data.filter((pi) => pi.metadata?.eventId).length,
    confirmed: [],
    released: [],
    skipped: [],
    failed: [],
    deferred: 0,
  };

  for (const [index, paymentIntent] of selected.entries()) {
    if (clock() - started >= budget) {
      result.deferred = selected.length - index;
      break;
    }
    try {
      const current = await getStripe().paymentIntents.retrieve(paymentIntent.id);
      if (current.status !== "requires_capture") {
        result.skipped.push(paymentIntent.id);
        console.log(`Authorisation sweep: ${paymentIntent.id} is now ${current.status}, skipped`);
        continue;
      }
      const refusal = await confirmPaidOrder(current);
      (refusal ? result.released : result.confirmed).push(paymentIntent.id);
      console.log(
        `Authorisation sweep: ${paymentIntent.id} for event ${paymentIntent.metadata.eventId} ` +
        (refusal ? `released (${refusal})` : "confirmed"),
      );
    } catch (err) {
      result.failed.push(paymentIntent.id);
      console.error(`Authorisation sweep: ${paymentIntent.id} failed:`, err);
      reportCaught(err, "lifecycle:authorisation-sweep");
    }
  }

  console.log(
    `Authorisation sweep: ${result.found} waiting, ${result.confirmed.length} confirmed, ` +
    `${result.released.length} released, ${result.skipped.length} skipped, ${result.failed.length} failed, ${result.deferred} deferred` +
    (page.has_more ? " (more than one search page waiting)" : ""),
  );
  return result;
}
