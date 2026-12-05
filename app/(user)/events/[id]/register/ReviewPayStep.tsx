"use client";

import { useEffect, useState } from "react";
import { loadStripe, type StripeElementsOptions } from "@stripe/stripe-js";
import { Elements, PaymentElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { ArrowLeft, Check, ChevronDown, CreditCard, Timer } from "lucide-react";
import { STILL_CONFIRMING_MESSAGE, waitForEntry } from "@/lib/checkout-status-client";
import { formatHoldTime, secondsUntil } from "@/lib/hold-time";

const stripePublishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "";

/** The step footer's way back: an outlined pill, the same as the rest of the platform's back links. */
export const backBtnCls =
  "inline-flex items-center gap-2 h-11 px-5 rounded-full border border-dark-lighter text-light font-headline text-[12px] font-bold uppercase tracking-[0.12em] hover:border-primary hover:text-primary transition-colors";

let stripePromise: ReturnType<typeof loadStripe> | null = null;
function getStripe() {
  if (!stripePromise && stripePublishableKey) stripePromise = loadStripe(stripePublishableKey);
  return stripePromise;
}

export interface ReviewRow {
  label: string;
  value: string;
}

interface ReviewPayStepProps {
  /** Empty on a free order, which has no PaymentIntent behind it. */
  clientSecret: string;
  eventId: string;
  /**
   * A free order: nothing is charged, so no card is collected and confirming
   * writes the registration straight away via onFreeSubmit.
   */
  free: boolean;
  /**
   * A signed-in free RSVP. The account is the attendee, so there is no payment
   * section and the copy talks about the RSVP rather than a ticket order.
   */
  rsvp?: boolean;
  reviewRows: ReviewRow[];
  /** Whole button text, e.g. "Confirm & pay $54.45" or "Confirm registration". */
  confirmLabel: string;
  /** This event's actual refund policy, so terms are concrete rather than boilerplate. */
  refundLines: string[];
  /** What cancelling right now would return, e.g. "Cancel today and you get A$134.55 back." */
  refundHeadline: string;
  /** Present only when there is a previous step to return to. */
  onBack?: () => void;
  onConfirmed: (reference: string) => void;
  /**
   * Paid order only: the card went through but the entry could not be saved
   * (the event filled or changed meanwhile), so the hold was released. The
   * PaymentIntent cannot be used again.
   */
  onNotConfirmed?: (message: string) => void;
  /** Commits a free registration. Resolves to the reference, or null on failure. */
  onFreeSubmit?: () => Promise<string | null>;
  onError: (msg: string) => void;
  /** Free RSVP only: whether the order can be confirmed. Defaults to true. */
  ready?: boolean;
  /** Free RSVP only: the step counter, e.g. "2 / 2". */
  stepLabel?: string;
  /**
   * Paid order on a capped event: when the held place goes back (#639), as a
   * time on this device's clock. Shows the countdown. Null when nothing is held.
   */
  holdDeadline?: number | null;
  /** The hold ran out before the athlete paid. The page shows "start again". */
  onHoldExpired?: () => void;
}

export default function ReviewPayStep(props: ReviewPayStepProps) {
  // A free order never touches Stripe, so it renders outside Elements and does
  // not care whether Stripe is configured at all.
  if (props.free) {
    return (
      <ReviewForm
        {...props}
        ready={props.ready !== false}
        submit={async () => {
          if (!props.onFreeSubmit) return false;
          const reference = await props.onFreeSubmit();
          if (!reference) return false;
          props.onConfirmed(reference);
          return true;
        }}
      />
    );
  }

  const stripe = getStripe();

  if (!stripe || !props.clientSecret) {
    return (
      <div className="bg-dark border border-dark-lighter rounded-[14px] p-6 text-center">
        <p className="text-[13px] text-muted">
          Stripe is not configured. Add NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY to enable payments.
        </p>
      </div>
    );
  }

  const options: StripeElementsOptions = {
    clientSecret: props.clientSecret,
    appearance: {
      theme: "night",
      variables: {
        colorPrimary: "#B3E153",
        colorBackground: "#2a2a2a",
        colorText: "#f5f7fa",
        colorDanger: "#ef4444",
        fontFamily: "Chakra Petch, system-ui, sans-serif",
        borderRadius: "10px",
      },
    },
  };

  return (
    <Elements stripe={stripe} options={options}>
      <StripeReviewForm {...props} />
    </Elements>
  );
}

function StripeReviewForm(props: ReviewPayStepProps) {
  const stripe = useStripe();
  const elements = useElements();

  const submit = async (): Promise<boolean> => {
    if (!stripe || !elements) return false;

    const { error: submitError } = await elements.submit();
    if (submitError) {
      props.onError(submitError.message ?? "Payment failed.");
      return false;
    }

    // Record the terms acceptance on the PaymentIntent before charging, so the
    // entry stores what the athlete actually agreed to.
    const accepted = await fetch("/api/checkout/accept-terms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientSecret: props.clientSecret }),
    }).catch(() => null);
    if (!accepted?.ok) {
      const body = (await accepted?.json().catch(() => null)) as { error?: string; expired?: boolean } | null;
      // The held place ran out (the server's clock decides, not this one's).
      if (body?.expired && props.onHoldExpired) {
        props.onHoldExpired();
        return false;
      }
      props.onError(body?.error ?? "Could not record your acceptance of the terms. Please try again.");
      return false;
    }

    const { error, paymentIntent } = await stripe.confirmPayment({
      elements,
      clientSecret: props.clientSecret,
      confirmParams: {
        return_url: `${window.location.origin}/events/${props.eventId}/register/confirmation`,
      },
      redirect: "if_required",
    });

    if (error) {
      props.onError(error.message ?? "Payment failed.");
      return false;
    }
    // The card is only authorised (#569). The place is not secured until the
    // server has saved the entry and captured the payment, so wait for that.
    const paid = paymentIntent && ["requires_capture", "succeeded", "processing"].includes(paymentIntent.status);
    if (!paymentIntent || !paid) return false;

    const outcome = await waitForEntry(props.clientSecret);
    if (outcome.state === "confirmed") {
      props.onConfirmed(paymentIntent.id);
      return true;
    }
    if (outcome.state === "not_confirmed") {
      // This payment is finished with. Start a fresh one if they try again.
      if (props.onNotConfirmed) props.onNotConfirmed(outcome.message);
      else props.onError(outcome.message);
      return false;
    }
    props.onError(STILL_CONFIRMING_MESSAGE);
    return false;
  };

  return <ReviewForm {...props} ready={!!stripe} submit={submit} />;
}

/**
 * The review card itself. Shared by both paths: the only difference is whether
 * a card is collected, and what confirming does.
 */
function ReviewForm({
  free,
  rsvp,
  ready,
  submit,
  reviewRows,
  confirmLabel,
  refundLines,
  refundHeadline,
  onBack,
  onError,
  stepLabel = "3 / 3",
  holdDeadline,
  onHoldExpired,
}: ReviewPayStepProps & { ready: boolean; submit: () => Promise<boolean> }) {
  const [terms, setTerms] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const secondsLeft = useSecondsLeft(holdDeadline ?? null);
  const holdExpired = secondsLeft === 0;

  // Out of time with nothing in flight: hand over to the page's expired state.
  // A payment already submitted is left to finish; the server decides it.
  useEffect(() => {
    if (holdExpired && !submitting) onHoldExpired?.();
  }, [holdExpired, submitting, onHoldExpired]);

  const handleConfirm = async () => {
    if (!ready || !terms || submitting || holdExpired) return;
    setSubmitting(true);
    onError("");
    // A truthy result means the confirmation screen is taking over, so the
    // button stays in its submitting state rather than flicking back.
    const done = await submit();
    if (!done) setSubmitting(false);
  };

  return (
    <>
      <div
        data-testid={rsvp ? "rsvp-review" : "registration-review"}
        className="bg-dark border border-dark-lighter rounded-[14px] p-6"
      >
        <div className="font-headline text-[10.5px] font-bold uppercase tracking-[0.15em] text-muted mb-4">
          {rsvp ? "Review your RSVP" : "Review your registration"}
        </div>

        <div className="mb-5">
          {reviewRows.map((r) => (
            <div
              key={r.label}
              className="flex justify-between items-baseline gap-4 py-[11px] border-b border-white/[0.06] last:border-b-0"
            >
              <span className="text-[13px] text-muted shrink-0">{r.label}</span>
              <span className="font-headline text-[13px] font-bold text-light text-right max-w-[60%]">{r.value}</span>
            </div>
          ))}
        </div>

        {secondsLeft != null && <HoldCountdown secondsLeft={secondsLeft} />}

        {/* Payment. A free event collects no card and says so, so the step does
            not look broken where the card field would be. An RSVP has no
            payment section at all: the athlete never leaves the account flow. */}
        {!rsvp && (
          <div className="bg-dark-light border border-dark-lighter rounded-[12px] p-5 mb-5">
            <div className="font-headline text-[10px] font-bold uppercase tracking-[0.2em] text-muted mb-4">
              {free ? "Payment not required" : "Payment"}
            </div>
            {free ? (
              <p className="text-[12.5px] text-muted leading-relaxed">
                This event is free. There is nothing to pay, so no card details are needed.
              </p>
            ) : (
              <PaymentElement />
            )}
          </div>
        )}

        {/* What cancelling would return, stated before they pay rather than buried in
            terms. Empty on a free event, which has no refund policy to state. */}
        {refundHeadline && (
          <div className="rounded-[12px] border border-dark-lighter bg-dark px-4 py-3 mb-4">
            <p className="text-[12.5px] text-light leading-relaxed">{refundHeadline}</p>
          </div>
        )}

        {/* Terms */}
        <div className="flex items-start gap-3">
          <button
            type="button"
            role="checkbox"
            aria-checked={terms}
            aria-label="I agree to the Startline Terms of Service and this event's entry terms and waiver"
            aria-describedby="registration-terms-copy"
            onClick={() => setTerms((t) => !t)}
            className="shrink-0 mt-0.5"
          >
            <span
              className={`w-[18px] h-[18px] rounded-[5px] border-2 flex items-center justify-center transition-colors ${
                terms ? "bg-primary border-primary" : "border-dark-lighter"
              }`}
            >
              {terms && <Check className="w-3 h-3 text-dark" strokeWidth={3} />}
            </span>
          </button>
          {/* Keep the sentence as text around the live links and the disclosure
              control. Making each fragment its own button collapsed the spaces
              at the inline-block edges, which is what joined the words. */}
          <div id="registration-terms-copy" className="text-[12.5px] text-muted leading-relaxed">
            I agree to the Startline{" "}
            <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
              Terms of Service
            </a>{" "}
            and this event&apos;s{" "}
            <button
              type="button"
              onClick={() => setShowTerms((s) => !s)}
              aria-expanded={showTerms}
              className="text-primary hover:underline"
            >
              entry terms &amp; waiver
            </button>
            , and confirm the details above are correct.
          </div>
        </div>

        {showTerms && (
          <div className="mt-3 rounded-lg border border-dark-lighter bg-dark-light overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-dark-lighter">
              <span className="font-headline text-[11px] font-bold uppercase tracking-widest text-primary">Entry terms &amp; waiver</span>
              <button type="button" onClick={() => setShowTerms(false)} aria-label="Close entry terms">
                <ChevronDown className="w-4 h-4 text-muted rotate-180" />
              </button>
            </div>
            <div className="px-4 py-3 max-h-40 overflow-y-auto text-muted text-[12px] leading-relaxed space-y-2">
              <p>The organiser runs this event and sets its rules. By entering, you accept the event waiver and agree to take part in line with those rules and the event staff&apos;s instructions on the day.</p>
              <p>
                Your details, including any medical and emergency contact information, go to the organiser so it can run the event safely. See our{" "}
                <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Privacy Policy</a>.
              </p>
              {refundLines.length > 0 && (
                <div>
                  <p className="font-headline text-[10px] font-bold uppercase tracking-widest text-primary mb-1">Refund policy</p>
                  {refundLines.map((line, i) => <p key={i}>{line}</p>)}
                </div>
              )}
              {!free && <p>If the organiser cancels the event, you get a full refund, booking fee included.</p>}
              <p>Please check your details before you {free ? "register" : "pay"}.</p>
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-between items-center mt-5">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className={backBtnCls}
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back
          </button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-3">
          <span className="font-headline text-[10px] uppercase tracking-[0.15em] text-muted-dark">{stepLabel}</span>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!terms || !ready || submitting || holdExpired}
            className="inline-flex items-center gap-2 h-11 px-[22px] rounded-xl bg-machined text-dark font-headline text-[12px] font-bold uppercase tracking-[0.13em] shadow-machined hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-0 active:translate-y-0 active:shadow-none transition-all disabled:opacity-40 disabled:pointer-events-none"
          >
            {submitting ? (
              <><span className="w-4 h-4 border-2 border-dark/40 border-t-dark rounded-full animate-spin" /> {free ? "Registering…" : "Processing…"}</>
            ) : (
              <>
                {free ? <Check className="w-3.5 h-3.5" strokeWidth={3} /> : <CreditCard className="w-3.5 h-3.5" />}
                {confirmLabel}
              </>
            )}
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * Whole seconds until `deadline` (a time on this device's clock), ticking once
 * a second. Null when there is no deadline.
 */
function useSecondsLeft(deadline: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline == null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [deadline]);
  return deadline == null ? null : secondsUntil(deadline, now);
}

/** How long the athlete's place is held for (#639). Capped events only. */
function HoldCountdown({ secondsLeft }: { secondsLeft: number }) {
  const urgent = secondsLeft <= 120;
  return (
    <div
      data-testid="hold-countdown"
      role="timer"
      aria-live="off"
      className={`flex items-center justify-between gap-3 rounded-[12px] border px-4 py-3 mb-5 ${
        urgent ? "border-primary/60 bg-primary/[0.06]" : "border-dark-lighter bg-dark-light"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <Timer className={`w-4 h-4 shrink-0 ${urgent ? "text-primary" : "text-muted"}`} />
        <span className="text-[12.5px] text-muted leading-snug">
          Your place is held while you pay.
        </span>
      </div>
      <span
        className={`font-headline text-[15px] font-bold tabular-nums tracking-[0.08em] shrink-0 ${
          urgent ? "text-primary" : "text-light"
        }`}
        aria-label={`${Math.ceil(secondsLeft / 60)} minutes left to pay`}
      >
        {formatHoldTime(secondsLeft)}
      </span>
    </div>
  );
}
