"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { STILL_CONFIRMING_MESSAGE, waitForEntry, type EntryOutcome } from "@/lib/checkout-status-client";

/**
 * Where Stripe returns the athlete after a 3-D Secure or other redirect. The
 * card is only authorised at that point (#569), so the page waits for the
 * server to save the entry and capture the payment before saying it is done.
 * Stripe appends the PaymentIntent's client secret to the URL.
 */
type View = "checking" | EntryOutcome["state"];

export default function ConfirmationPage() {
  const params = useParams();
  const eventId = params.id as string;
  const [view, setView] = useState<View>("checking");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const clientSecret = new URLSearchParams(window.location.search).get("payment_intent_client_secret");
    const controller = new AbortController();
    // Without a secret (the page opened directly) there is nothing to check,
    // so it must not claim the entry is confirmed.
    const outcome: Promise<EntryOutcome> = clientSecret
      ? waitForEntry(clientSecret, { signal: controller.signal })
      : Promise.resolve({ state: "timeout" });
    outcome.then((result) => {
      if (controller.signal.aborted) return;
      setView(result.state);
      if (result.state === "not_confirmed") setMessage(result.message);
    });
    return () => controller.abort();
  }, []);

  const heading =
    view === "confirmed" ? <>Registration<br /><span className="text-primary">confirmed.</span></>
    : view === "not_confirmed" ? <>Entry not<br /><span className="text-primary">confirmed.</span></>
    : <>Confirming<br /><span className="text-primary">your place.</span></>;

  const body =
    view === "confirmed"
      ? "Your payment has been processed and your spot is secured. You'll receive a confirmation email shortly with all the event details."
      : view === "not_confirmed"
        ? message
        : view === "timeout"
          ? STILL_CONFIRMING_MESSAGE
          : "Your card is authorised. We're saving your entry now, which only takes a moment.";

  return (
    <div className="min-h-screen bg-dark-darker flex items-center justify-center">
      <div className="max-w-[520px] mx-auto px-5 text-center">
        <h1 className="font-headline text-[clamp(30px,4vw,46px)] font-bold italic tracking-[-0.04em] text-light leading-[.95] mb-3.5">
          {heading}
        </h1>

        <p className="text-[14px] text-muted max-w-[360px] mx-auto mb-8 leading-relaxed" role="status" aria-live="polite">
          {body}
        </p>

        {view === "checking" ? (
          <span className="inline-block w-6 h-6 border-2 border-dark-lighter border-t-primary rounded-full animate-spin" aria-hidden />
        ) : (
          <div className="flex flex-col items-center gap-3">
            <Link
              href={`/events/${eventId}`}
              className="w-full max-w-[360px] flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-machined text-dark font-headline text-[12px] font-bold uppercase tracking-[0.13em] shadow-machined hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-0 active:translate-y-0 active:shadow-none transition-all"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to event
            </Link>
            <Link
              href="/events"
              className="font-headline text-[12px] font-bold uppercase tracking-[0.12em] text-muted hover:text-primary transition-colors"
            >
              Browse more events
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
