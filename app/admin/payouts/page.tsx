"use client";

import { useState, useCallback } from "react";
import {
  AlertTriangle,
  CheckCircle,
  Clock,
  HandCoins,
  Link2,
  RefreshCw,
  RotateCcw,
  Send,
  XCircle,
} from "lucide-react";
import { useApiResource } from "@/hooks/useApiResource";

export const dynamic = "force-dynamic";

interface PayoutEvent {
  id: string;
  title: string;
  eventDate: string;
  endDate: string | null;
  organiser: { id: string; orgName: string | null };
  netCents: number;
  /** Refunds and disputes in Stripe already taken off netCents. */
  deductedCents: number;
  /** A card dispute is open, so the payout is held. */
  onHold: boolean;
  holdReason: "dispute" | "refunds" | null;
}

interface PayoutAttention {
  eventId: string;
  title: string;
  eventDate: string;
  endDate: string | null;
  organiser: { id: string; orgName: string | null };
  netCents: number;
  status: "SUBMITTING" | "NEEDS_RECONCILIATION";
  lastError: string | null;
  updatedAt: string;
}

/** A refund Stripe accepted, then reported failed (lib/refund-failures.ts). */
interface FailedRefund {
  registrationId: string;
  athleteName: string;
  athleteEmail: string;
  eventId: string;
  eventTitle: string;
  organiserName: string | null;
  refundId: string | null;
  refundCents: number | null;
  failedAt: string;
  reason: string;
}

/** What an organiser still owes for one event (lib/organiser-recovery.ts). */
interface EventRecovery {
  eventId: string;
  title: string;
  organiser: { id: string; orgName: string | null };
  owedCents: number;
  recoveredCents: number;
  outstandingCents: number;
  lines: {
    adjustmentId: string;
    kind: "REFUND" | "DISPUTE";
    stripeObjectId: string;
    owedCents: number;
    recoveredAt: string | null;
    createdAt: string;
  }[];
}

type PayoutPage = {
  events: PayoutEvent[];
  attention: PayoutAttention[];
  owed: EventRecovery[];
  failedRefunds: FailedRefund[];
};

const formatAud = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function formatDate(iso: string) {
  try {
    return new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return iso;
  }
}

export default function AdminPayoutsPage() {
  const [running, setRunning] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>([]);
  const [payoutIds, setPayoutIds] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});

  const load = useCallback(async (signal: AbortSignal): Promise<PayoutPage> => {
    const res = await fetch("/api/admin/payouts", { signal });
    const data = await res.json() as Partial<PayoutPage> & { error?: string };
    if (!res.ok) throw new Error(data.error ?? "Failed to load payouts.");
    return {
      events: data.events ?? [],
      attention: data.attention ?? [],
      owed: data.owed ?? [],
      failedRefunds: data.failedRefunds ?? [],
    };
  }, []);

  const {
    data,
    loading,
    error: loadError,
    reload: reloadPayouts,
    setData: setPayoutPage,
  } = useApiResource<PayoutPage>(load);
  const events = data?.events ?? [];
  const attention = data?.attention ?? [];
  const owed = data?.owed ?? [];
  const failedRefunds = data?.failedRefunds ?? [];
  const error = loadError ?? actionError;

  /** POST an admin action, then reload the page's lists. */
  const act = async (key: string, url: string, body: unknown, fallback: string) => {
    setBusyAction(key);
    setActionError("");
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? fallback);
      }
      await reloadPayouts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusyAction(null);
    }
  };

  const resolveFailedRefund = (registrationId: string) =>
    act(
      `failed-${registrationId}`,
      "/api/admin/payouts/failed-refunds",
      { registrationId, note: resolveNotes[registrationId]?.trim() ?? "" },
      "Could not resolve the refund.",
    );

  const markRecovered = (adjustmentId: string) =>
    act(
      `recovery-${adjustmentId}`,
      "/api/admin/payouts/recovery",
      { adjustmentId },
      "Could not record the recovery.",
    );

  const runPayout = async (eventId: string) => {
    setRunning(eventId);
    setActionError("");
    try {
      const res = await fetch("/api/admin/payouts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId }),
      });
      if (!res.ok) {
        const data = await res.json() as { error?: string };
        throw new Error(data.error ?? "Payout failed.");
      }
      setDone((prev) => [...prev, eventId]);
      setPayoutPage((prev) => prev ? {
        ...prev,
        events: prev.events.filter((event) => event.id !== eventId),
      } : prev);
      await reloadPayouts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Payout failed.");
    } finally {
      setRunning(null);
    }
  };

  const reconcile = async (
    eventId: string,
    resolution: "link" | "no_payout",
    stripePayoutId?: string,
  ) => {
    setReconciling(eventId);
    setActionError("");
    try {
      const body = resolution === "link"
        ? { eventId, resolution, stripePayoutId }
        : { eventId, resolution, confirm: true };
      const res = await fetch("/api/admin/payouts/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json() as { error?: string };
        throw new Error(data.error ?? "Could not reconcile the payout.");
      }
      setPayoutIds((prev) => {
        const next = { ...prev };
        delete next[eventId];
        return next;
      });
      await reloadPayouts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not reconcile the payout.");
    } finally {
      setReconciling(null);
    }
  };

  const confirmNoPayout = (event: PayoutAttention) => {
    const confirmed = window.confirm(
      `Only confirm this after checking ${event.organiser.orgName ?? "the organiser"}'s Stripe account and seeing no ${formatAud(event.netCents)} payout. The event will be available to pay out again.`,
    );
    if (confirmed) void reconcile(event.eventId, "no_payout");
  };

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-8 pt-14">
      <div className="mb-8">
        <h1 className="font-headline text-2xl sm:text-3xl font-black italic tracking-tighter text-light">
          Stripe payouts
        </h1>
        <p className="font-headline text-[11px] uppercase tracking-widest text-muted mt-1">
          Push event earnings from the organiser&apos;s Stripe Express balance to their bank account
        </p>
      </div>

      {error && (
        <div className="mb-6 rounded border border-red-500/40 bg-red-500/10 px-4 py-3 font-headline text-[12px] uppercase tracking-widest text-red-300">
          {error}
        </div>
      )}

      {attention.length > 0 && (
        <div className="mb-6 rounded-lg border border-amber-400/30 bg-amber-400/[0.06]">
          <div className="flex items-center gap-2 border-b border-amber-400/20 px-5 py-4">
            <AlertTriangle className="w-4 h-4 text-amber-300" />
            <span className="font-headline text-[12px] font-bold uppercase tracking-widest text-amber-200">
              Needs attention
            </span>
          </div>
          <ul className="divide-y divide-amber-400/10">
            {attention.map((event) => (
              <li key={event.eventId} className="px-5 py-4">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <p className="font-headline text-[15px] font-black italic tracking-tighter text-light">
                    {event.title}
                  </p>
                  <span className="font-headline text-[13px] font-black text-amber-200">
                    {formatAud(event.netCents)}
                  </span>
                </div>
                <p className="font-headline text-[11px] uppercase tracking-widest text-muted mt-0.5">
                  {event.organiser.orgName ?? "Organiser"} · {event.status === "SUBMITTING"
                    ? "request in progress or interrupted"
                    : "reconciliation required"}
                </p>
                {event.lastError && (
                  <p className="font-headline text-[11px] text-amber-200/80 mt-2">
                    {event.lastError}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    aria-label={`Stripe payout ID for ${event.title}`}
                    value={payoutIds[event.eventId] ?? ""}
                    onChange={(e) => setPayoutIds((prev) => ({
                      ...prev,
                      [event.eventId]: e.target.value,
                    }))}
                    placeholder="Stripe payout ID (po_…)"
                    className="w-56 rounded border border-white/[0.12] bg-[#0b0b0b] px-3 py-2 font-headline text-[12px] text-light placeholder:text-muted focus:border-primary focus:outline-none"
                  />
                  <button
                    onClick={() => void reconcile(
                      event.eventId,
                      "link",
                      payoutIds[event.eventId]?.trim(),
                    )}
                    disabled={
                      reconciling === event.eventId
                      || !payoutIds[event.eventId]?.trim()
                    }
                    className="inline-flex items-center gap-1.5 rounded border border-primary/60 px-3 py-2 font-headline text-[11px] font-bold uppercase tracking-widest text-primary disabled:opacity-50"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    {reconciling === event.eventId ? "Saving…" : "Link payout"}
                  </button>
                  <button
                    onClick={() => confirmNoPayout(event)}
                    disabled={reconciling === event.eventId}
                    className="inline-flex items-center gap-1.5 rounded px-3 py-2 font-headline text-[11px] font-bold uppercase tracking-widest text-muted hover:text-light disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    No payout — retry
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {failedRefunds.length > 0 && (
        <div className="mb-6 rounded-lg border border-red-500/30 bg-red-500/[0.06]" data-testid="failed-refunds">
          <div className="border-b border-red-500/20 px-5 py-4">
            <div className="flex items-center gap-2">
              <XCircle className="w-4 h-4 text-red-300" />
              <span className="font-headline text-[12px] font-bold uppercase tracking-widest text-red-200">
                Failed refunds
              </span>
            </div>
            <p className="text-[12.5px] text-muted mt-1.5 leading-relaxed">
              Stripe accepted these refunds and then reported them failed, so the athlete was never paid. Contact them,
              return the money another way, then mark it resolved with how you did it.
            </p>
          </div>
          <ul className="divide-y divide-red-500/10">
            {failedRefunds.map((refund) => {
              const key = `failed-${refund.registrationId}`;
              const note = resolveNotes[refund.registrationId] ?? "";
              return (
                <li key={refund.registrationId} className="px-5 py-4" data-testid="failed-refund">
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <p className="font-headline text-[15px] font-black italic tracking-tighter text-light">
                      {refund.athleteName}
                    </p>
                    {refund.refundCents != null && (
                      <span className="font-headline text-[13px] font-black text-red-200">
                        {formatAud(refund.refundCents)}
                      </span>
                    )}
                  </div>
                  <p className="font-headline text-[11px] uppercase tracking-widest text-muted mt-0.5">
                    {refund.eventTitle} · {refund.organiserName ?? "Organiser"} · failed {formatDate(refund.failedAt)}
                  </p>
                  <p className="text-[12.5px] text-red-200/90 mt-1.5">Failed because {refund.reason}.</p>
                  <p className="text-[12px] text-muted mt-0.5 break-all">
                    {refund.athleteEmail}{refund.refundId ? ` · ${refund.refundId}` : ""}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <input
                      aria-label={`How ${refund.athleteName} was paid back`}
                      value={note}
                      onChange={(e) => setResolveNotes((prev) => ({ ...prev, [refund.registrationId]: e.target.value }))}
                      placeholder="How they were paid back"
                      maxLength={500}
                      className="w-full sm:w-72 rounded border border-white/[0.12] bg-[#0b0b0b] px-3 py-2 font-headline text-[12px] text-light placeholder:text-muted focus:border-primary focus:outline-none"
                    />
                    <button
                      onClick={() => void resolveFailedRefund(refund.registrationId)}
                      disabled={busyAction === key || !note.trim()}
                      className="inline-flex items-center gap-1.5 rounded border border-primary/60 px-3 py-2 font-headline text-[11px] font-bold uppercase tracking-widest text-primary disabled:opacity-50"
                    >
                      <CheckCircle className="w-3.5 h-3.5" />
                      {busyAction === key ? "Saving…" : "Mark resolved"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="rounded-lg border border-white/[0.06] bg-[#111]">
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
          <span className="font-headline text-[12px] font-bold uppercase tracking-widest text-light">
            Ready to pay out
          </span>
          <button
            onClick={() => void reloadPayouts()}
            className="inline-flex items-center gap-1.5 font-headline text-[11px] font-bold uppercase tracking-widest text-muted hover:text-light"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {loading ? (
          <p className="px-5 py-8 font-headline text-[12px] uppercase tracking-widest text-muted">
            Loading…
          </p>
        ) : events.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
            <CheckCircle className="w-8 h-8 text-primary mb-3" />
            <p className="font-headline text-[13px] text-light">
              No events ready to pay out
            </p>
            <p className="font-headline text-[11px] uppercase tracking-widest text-muted mt-1">
              Events become eligible once their date has passed
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {events.map((event) => (
              <li key={event.id} className="flex items-center gap-4 px-5 py-4">
                <div className="flex-1 min-w-0">
                  <p className="font-headline text-[15px] font-black italic tracking-tighter text-light truncate">
                    {event.title}
                  </p>
                  <p className="font-headline text-[11px] uppercase tracking-widest text-muted mt-0.5">
                    {event.organiser.orgName ?? "Organiser"} · ended {formatDate(event.endDate ?? event.eventDate)}
                  </p>
                  {event.deductedCents > 0 && (
                    <p className="font-headline text-[11px] uppercase tracking-widest text-amber-200/80 mt-0.5">
                      Less {formatAud(event.deductedCents)} refunded or disputed in Stripe
                    </p>
                  )}
                  {event.onHold && (
                    <p className="inline-flex items-center gap-1.5 font-headline text-[11px] uppercase tracking-widest text-red-300 mt-0.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {event.holdReason === "refunds" ? "On hold: refund requests undecided" : "On hold: card dispute open"}
                    </p>
                  )}
                </div>
                <span className="font-headline text-[15px] font-black text-primary shrink-0">
                  {formatAud(event.netCents)}
                </span>
                <button
                  onClick={() => runPayout(event.id)}
                  disabled={event.onHold || running === event.id || done.includes(event.id)}
                  className="inline-flex items-center gap-1.5 rounded bg-primary px-3 py-2 font-headline text-[11px] font-bold uppercase tracking-widest text-[#141414] disabled:opacity-50 shrink-0"
                >
                  {done.includes(event.id) ? (
                    <><CheckCircle className="w-3.5 h-3.5" /> Sent</>
                  ) : running === event.id ? (
                    <><Clock className="w-3.5 h-3.5 animate-pulse" /> Sending…</>
                  ) : (
                    <><Send className="w-3.5 h-3.5" /> Pay out</>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-6 rounded-lg border border-white/[0.06] bg-[#111]" data-testid="organiser-owed">
        <div className="border-b border-white/[0.06] px-5 py-4">
          <div className="flex items-center gap-2">
            <HandCoins className="w-4 h-4 text-amber-300" />
            <span className="font-headline text-[12px] font-bold uppercase tracking-widest text-light">
              Owed by organisers
            </span>
          </div>
          <p className="text-[12.5px] text-muted mt-1.5 leading-relaxed">
            Refunds and lost disputes in Stripe after the event was paid out. Recover each amount from the organiser,
            then mark it recovered.
          </p>
        </div>
        {loading ? (
          <p className="px-5 py-8 font-headline text-[12px] uppercase tracking-widest text-muted">
            Loading…
          </p>
        ) : owed.length === 0 ? (
          <p className="px-5 py-8 font-headline text-[12px] uppercase tracking-widest text-muted">
            Nothing outstanding
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {owed.map((event) => (
              <li key={event.eventId} className="px-5 py-4" data-testid="owed-event">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <p className="flex-1 min-w-0 font-headline text-[15px] font-black italic tracking-tighter text-light">
                    {event.title}
                  </p>
                  <span className="font-headline text-[15px] font-black text-amber-200 shrink-0">
                    {formatAud(event.outstandingCents)}
                  </span>
                </div>
                <p className="font-headline text-[11px] uppercase tracking-widest text-muted mt-0.5">
                  {event.organiser.orgName ?? "Organiser"} · owes {formatAud(event.outstandingCents)}
                  {event.recoveredCents > 0
                    ? ` of ${formatAud(event.owedCents)} (${formatAud(event.recoveredCents)} recovered)`
                    : ""}
                </p>
                <ul className="mt-2 grid gap-1.5">
                  {event.lines.filter((line) => !line.recoveredAt).map((line) => {
                    const key = `recovery-${line.adjustmentId}`;
                    return (
                      <li key={line.adjustmentId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-[12.5px] text-muted-light">
                          {line.kind === "REFUND" ? "Refund in Stripe" : "Lost dispute, fee included"} ·{" "}
                          {formatAud(line.owedCents)} · {formatDate(line.createdAt)}
                        </span>
                        <span className="text-[12px] text-muted break-all">{line.stripeObjectId}</span>
                        <button
                          onClick={() => void markRecovered(line.adjustmentId)}
                          disabled={busyAction === key}
                          className="inline-flex items-center gap-1.5 rounded px-2 py-1 font-headline text-[11px] font-bold uppercase tracking-widest text-primary hover:text-light disabled:opacity-50"
                        >
                          <CheckCircle className="w-3.5 h-3.5" />
                          {busyAction === key ? "Saving…" : "Mark recovered"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
