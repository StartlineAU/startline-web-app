import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { confirmPaidOrder } from "@/lib/paid-order-confirm";
import { reportCaught } from "@/lib/error-reporting";

/**
 * Picks up paid checkouts nobody confirmed (#638).
 *
 * Checkout only authorises the card (#569). The entry is saved and the card
 * captured by `confirmPaidOrder`, from the `payment_intent.amount_capturable_updated`
 * webhook or from the confirmation page's status poll. If the webhook keeps
 * failing (an outage, a missing subscription, Stripe giving up after 3 days)
 * and the athlete closed the page, nothing else would. After about 7 days the
 * authorisation lapses: no charge, but no entry and no email either.
 *
 * The scheduled lifecycle worker runs this on every sweep. It finds checkout
 * PaymentIntents still waiting for capture well after the webhook should have
 * handled them, and runs the same idempotent confirm on each: it captures and
 * saves the entry, or releases the hold and emails the athlete.
 */

/** Old enough that the webhook and the status poll have clearly missed it. */
export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000;

/**
 * At most this many confirms per run. The worker sweeps every minute, so this
 * still clears 300 an hour while keeping one run short.
 */
export const SWEEP_MAX_PER_RUN = 5;

/**
 * Stop starting new confirms after this long. A confirm already started can
 * still take its own transaction timeout (up to 20 s waiting on an event lock),
 * so this stays well under the request's limit.
 */
export const SWEEP_TIME_BUDGET_MS = 10_000;

/** Stripe search's largest page. */
const SEARCH_PAGE_SIZE = 100;

/**
 * The Stripe search query. `created` is in seconds. The metadata check is done
 * in `selectSweepable` rather than here, because search can't test that a
 * metadata key exists.
 */
export function sweepSearchQuery(now: Date): string {
  const cutoff = Math.floor((now.getTime() - SWEEP_MIN_AGE_MS) / 1000);
  return `status:'requires_capture' AND created<${cutoff}`;
}

/**
 * Which search results to confirm on this run, oldest first, so the one
 * closest to lapsing goes first. The status and age are checked again because
 * Stripe's search index can lag a change by a minute or so.
 */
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
      // Only checkout's own intents: every one carries the event and organiser.
      Boolean(pi.metadata?.eventId) &&
      Boolean(pi.metadata?.organiserId),
    )
    .sort((a, b) => a.created - b.created)
    .slice(0, limit);
}

export interface AuthorisationSweepResult {
  /** Uncaptured checkout intents past the cutoff that the search returned. */
  found: number;
  /** Ran the confirm without it refusing: captured and entered, or already handled. */
  confirmed: string[];
  /** Ran the confirm and it refused: hold released and the athlete emailed. */
  released: string[];
  /** Captured or released since the search ran, so left to the webhook. */
  skipped: string[];
  /** The confirm threw. Left for the next run. */
  failed: string[];
  /** Selected but not started, because the run ran out of time. */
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
      // Search results are a snapshot from an index that can lag. Confirming a
      // stale "requires_capture" copy of an intent captured since would try to
      // capture it again, so read it fresh and leave anything that moved on.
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
