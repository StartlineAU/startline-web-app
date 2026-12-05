"use client";

import { useState, useEffect, useCallback, useMemo, useRef, startTransition } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Plus, Minus, LogIn, Check, ChevronDown, Timer } from "lucide-react";
import SignInModal from "@/components/SignInModal";
import ParticipantFormSection, { GUEST_EMAIL_HINT } from "@/components/registration/ParticipantFormSection";
import SharedEmergencyContactSection from "@/components/registration/SharedEmergencyContactSection";
import StepRail from "@/components/registration/StepRail";
import OrderSummary from "@/components/registration/OrderSummary";
import ReviewPayStep, { backBtnCls, type ReviewRow } from "./ReviewPayStep";
import TurnstileWidget from "@/components/TurnstileWidget";
import TicketHolderToggle, { type TicketHolder } from "@/components/registration/TicketHolderToggle";
import SaveDetailsPrompt, { type ProfileUpdate } from "@/components/registration/SaveDetailsPrompt";
import { botCheckAppliesTo } from "@/lib/bot-check-hosts";
import { useAuthContext } from "@/context/AuthContext";
import { cn } from "@/lib/utils";
import { daysUntil, describeTiersWithDates, parseTiers, policyToday, refundAmountCents } from "@/lib/refund-policy";
import { isFreeEvent } from "@/lib/event-types";
import { MAX_TEAM_NAME_LENGTH, normaliseTeamName, teamNameError, teamSizeLabel, teamSizeOf } from "@/lib/team-tickets";
import { getLifecyclePhase } from "@/lib/event-status";
import { useApiResource } from "@/hooks/useApiResource";
import { holdDeadlineFrom } from "@/lib/hold-time";

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
import {
  Skeleton, PageHeaderSkeleton, PageShellSkeleton,
} from "@/components/ui/skeleton";
import {
  splitFullName,
  validateParticipants,
  getRegistrationFormErrors,
  getEmergencyContactErrors,
  formatPhoneForDisplay,
  createEmptyParticipant,
  MAX_REGISTRATION_PARTICIPANTS,
  matchPreviousTickets,
  type ParticipantFormErrors,
  type RegistrationFormData,
  type EmergencyContact,
  type EmergencyContactErrors,
} from "@/lib/registration-form";
import { formatEventPlace } from "@/lib/event-place";

interface Wave {
  label: string;
  price: string;
  qty?: number;
  date?: string;
  closes?: string;
  startTime?: string;
  /** Team ticket: members per team. `price` is per person, `qty` counts teams. */
  teamSize?: number;
}

interface EventData {
  id: string;
  title: string;
  eventDate: string;
  startTime: string;
  status?: string;
  startsAtUtc?: string | null;
  endsAtUtc?: string | null;
  venue: string;
  city: string;
  state: string;
  waves: Wave[];
  feeStructure: string;
  refundTiers: unknown;
  registrationType: string;
  coverImageUrl: string | null;
  organiser: { id: string; orgName: string | null; logoUrl: string | null };
}

interface ProfilePrefill {
  email: string;
  firstName: string;
  lastName: string;
  mobile: string;
  dateOfBirth: string;
  gender: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
}

// The saved details "Save to my profile" can fill in (email always exists).
const PROFILE_FIELDS = [
  "firstName", "lastName", "mobile", "dateOfBirth", "gender", "emergencyContactName", "emergencyContactPhone",
] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];

function savedContactIsSelf(p: ProfilePrefill): boolean {
  if (!p.emergencyContactName.trim() || !p.emergencyContactPhone.trim()) return false;
  const errors = getEmergencyContactErrors(
    { name: p.emergencyContactName, phone: p.emergencyContactPhone },
    [{ ...createEmptyParticipant(), ...p }]
  );
  return Object.keys(errors).length > 0;
}

interface WaveAvailability {
  label: string;
  /** Tickets, or teams on a team ticket. */
  qty: number | null;
  confirmed: number;
  teamSize?: number | null;
}
interface Availability {
  cap: number | null;
  confirmed: number;
  waves: WaveAvailability[];
}

const PLATFORM_FEE_PCT = 0.0395;
const PLATFORM_FEE_FIXED = 1.45;
// Show a "limited remaining" nudge once a tier (or the event) is at or below
// this many spots — enough urgency without exposing precise sales figures.
const LOW_STOCK_THRESHOLD = 10;

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function waveIsOpen(wave: Wave, today = todayIso()): boolean {
  const closes = wave.closes || wave.date;
  return !closes || closes >= today;
}
function formatEventDate(dateStr: string, timeStr?: string): string {
  try {
    const d = new Date(dateStr + "T00:00:00");
    const date = d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    if (!timeStr) return date;
    const t = new Date(`1970-01-01T${timeStr}`).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true });
    return `${date} · ${t}`;
  } catch {
    return dateStr;
  }
}
const money = (n: number) => `$${n.toFixed(2)}`;
/** "$0.00" reads like a mistake on a free ticket, so say what it means. */
const priceLabel = (n: number) => (n > 0 ? money(n) : "Free");

/** "2 × General", or "2 teams × Pairs" for a team ticket. */
function tierLineLabel(t: { label: string; qty: number; teamSize: number | null }): string {
  if (t.teamSize) return `${t.qty} team${t.qty === 1 ? "" : "s"} × ${t.label} (${t.qty * t.teamSize} people)`;
  return t.qty > 1 ? `${t.qty} × ${t.label}` : t.label;
}

/**
 * Whether ticket slot `index` is a team member other than its team's first:
 * the only slots whose details can be added after checkout.
 */
function isTeammateSlot(teams: (number | undefined)[], index: number): boolean {
  const team = teams[index];
  return team != null && teams.indexOf(team) !== index;
}

/**
 * Keep already-entered details attached to the right ticket when the buyer
 * goes back and changes quantities: match previous participants to the new
 * ticket list by tier first, then fill remaining slots positionally.
 */
function reconcileParticipants(
  prev: RegistrationFormData[],
  prevWaves: string[],
  nextWaves: string[]
): RegistrationFormData[] {
  return matchPreviousTickets(prev.length, prevWaves, nextWaves).map((index) =>
    index == null ? createEmptyParticipant() : prev[index],
  );
}

const continueBtnCls =
  "inline-flex items-center gap-2 h-11 px-[22px] rounded-xl bg-machined text-dark font-headline text-[12px] font-bold uppercase tracking-[0.13em] shadow-machined hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-0 active:translate-y-0 active:shadow-none transition-all disabled:opacity-40 disabled:pointer-events-none";

const stepperBtnCls =
  "w-[30px] h-[30px] p-0 rounded-full border-2 border-dark-lighter grid place-items-center leading-none text-light hover:border-primary hover:text-primary transition-colors disabled:opacity-30 disabled:pointer-events-none";

export default function RegisterPage() {
  const params = useParams();
  // A new event is a new wizard: clear the block and every other per-event
  // field rather than carrying them across an in-app navigation.
  return <RegisterContent key={String(params.id)} />;
}

function RegisterContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const eventId = params.id as string;
  const preselectedWave = searchParams.get("wave") ?? "";
  const { status } = useAuthContext();

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [error, setError] = useState("");
  const [isSignInOpen, setIsSignInOpen] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  // Turnstile only works on hostnames whitelisted on the widget; Amplify
  // preview URLs are dynamic and can't be enumerated, so hide it there (the
  // server fails open for those hosts). Start hidden to keep SSR/hydration in
  // sync, then reveal once we know the real hostname.
  const [showTurnstile, setShowTurnstile] = useState(false);
  useEffect(() => {
    startTransition(() => {
      setShowTurnstile(Boolean(TURNSTILE_SITE_KEY) && botCheckAppliesTo(window.location.hostname));
    });
  }, []);

  // Tickets chosen on step 1: wave label → quantity. Locked once the buyer
  // moves on; changing it means going Back to this step.
  const [quantities, setQuantities] = useState<Record<string, number>>(() =>
    preselectedWave ? { [preselectedWave]: 1 } : {}
  );
  // Wave label per participant, aligned with `participants` (set on Continue).
  const [ticketWaves, setTicketWaves] = useState<string[]>([]);
  // Team ticket members: the index of each participant's team in `teamNames`,
  // aligned with `participants`. Undefined on an individual ticket.
  const [ticketTeams, setTicketTeams] = useState<(number | undefined)[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]);
  const [teamNameErrors, setTeamNameErrors] = useState<Record<number, string>>({});
  // Team members whose details the buyer will add later from Activity,
  // aligned with `participants`. Only a member other than a team's first can be.
  const [detailsLater, setDetailsLater] = useState<boolean[]>([]);
  const [participants, setParticipants] = useState<RegistrationFormData[]>(() => [createEmptyParticipant()]);
  const [openTicket, setOpenTicket] = useState(0);
  const [useSharedContact, setUseSharedContact] = useState(true);
  const [sharedEmergencyContact, setSharedEmergencyContact] = useState<EmergencyContact>({ name: "", phone: "" });
  const [fieldErrors, setFieldErrors] = useState<ParticipantFormErrors>({});
  const [emergencyContactErrors, setEmergencyContactErrors] = useState<EmergencyContactErrors>({});

  const [clientSecret, setClientSecret] = useState("");
  // The authoritative total, returned by /api/checkout. Null until it answers.
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  // A capped event holds the place while the athlete pays (#639): when that
  // hold runs out on this device's clock, and whether it already has.
  const [holdDeadline, setHoldDeadline] = useState<number | null>(null);
  const [holdExpired, setHoldExpired] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [confirmed, setConfirmed] = useState<{ ref: string; email: string; tierSummary: string; count: number; amount: string; free: boolean; later: number } | null>(null);
  // A duplicate can still lose the race against another tab. If the confirm
  // request says so, move to the same gate the precheck would have shown.
  const [rsvpBlockedAfterSubmit, setRsvpBlockedAfterSubmit] = useState(false);

  const prefilledRef = useRef(false);
  // Signed-in only: the buyer's saved details, and which ticket (if any) is
  // theirs. Every other ticket is for a guest and starts blank.
  const [profile, setProfile] = useState<ProfilePrefill | null>(null);
  const [selfIndex, setSelfIndex] = useState<number | null>(null);
  // Set on confirmation when the buyer's own ticket holds details their
  // profile lacks; the confirmation screen offers to save them.
  const [profileOffer, setProfileOffer] = useState<ProfileUpdate | null>(null);

  // A free RSVP is one ticket for the signed-in account, so the tier is chosen
  // directly rather than through the quantity steppers.
  const [freeRsvpWave, setFreeRsvpWave] = useState(preselectedWave);
  // The server tells us which account email the RSVP used; use that on the
  // confirmation screen even if the profile request is still in flight.
  const rsvpEmailRef = useRef("");

  // ── Load event ──
  const fetchEvent = useCallback(async (signal: AbortSignal) => {
    const response = await fetch(`/api/events?ids=${encodeURIComponent(eventId)}`, { signal });
    if (!response.ok) return null;
    const data = await response.json() as { events?: EventData[] };
    return data.events?.find((event) => event.id === eventId) ?? null;
  }, [eventId]);

  const { data: event, loading } = useApiResource<EventData | null>(fetchEvent, { key: eventId });

  // ── Load live availability (cap + per-tier confirmed counts) ──
  const fetchAvailability = useCallback(async (signal: AbortSignal) => {
    const response = await fetch(`/api/events/${eventId}/availability`, { signal });
    return response.ok ? await response.json() as Availability : null;
  }, [eventId]);

  const { data: availability } = useApiResource<Availability | null>(fetchAvailability, {
    key: eventId,
  });

  useEffect(() => {
    if (!availability) return;
    // Trim any preselected/held quantities that exceed what's actually left
    // (e.g. a `?wave=` deep link into a now-sold-out or nearly-full tier).
    const byLabel: Record<string, WaveAvailability> = {};
    for (const wave of availability.waves) byLabel[wave.label] = wave;
    startTransition(() => {
      setQuantities((prev) => {
        let changed = false;
        let running = 0;
        const next: Record<string, number> = {};
        for (const [label, qty] of Object.entries(prev)) {
          const wave = byLabel[label];
          // A team ticket's quantity is teams; the event cap is people.
          const size = teamSizeOf(wave) ?? 1;
          const tierLeft = wave && wave.qty != null ? Math.max(0, wave.qty - wave.confirmed) : Infinity;
          const capLeft = availability.cap != null ? Math.max(0, availability.cap - availability.confirmed - running) : Infinity;
          const allowed = Math.max(0, Math.min(qty, tierLeft, Math.floor(capLeft / size)));
          if (allowed !== qty) changed = true;
          next[label] = allowed;
          running += allowed * size;
        }
        return changed ? next : prev;
      });
    });
  }, [availability]);

  // ── Prefill first participant from profile (signed-in) ──
  useEffect(() => {
    if (status !== "authenticated" || prefilledRef.current) return;
    prefilledRef.current = true;
    fetch("/api/user/profile")
      .then((r) => (r.ok ? r.json() : null))
      .then((profile: {
        email?: string;
        name?: string | null;
        mobile?: string | null;
        dateOfBirth?: string | null;
        gender?: string | null;
        emergencyContactName?: string | null;
        emergencyContactPhone?: string | null;
      } | null) => {
        if (!profile) return;
        const { firstName, lastName } = splitFullName(profile.name);
        const prefill: ProfilePrefill = {
          email: profile.email ?? "",
          firstName,
          lastName,
          mobile: profile.mobile ? formatPhoneForDisplay(profile.mobile) : "",
          dateOfBirth: profile.dateOfBirth ?? "",
          gender: profile.gender ?? "",
          emergencyContactName: profile.emergencyContactName ?? "",
          emergencyContactPhone: profile.emergencyContactPhone
            ? formatPhoneForDisplay(profile.emergencyContactPhone)
            : "",
        };
        // A saved emergency contact that is the account holder themselves
        // (older profiles could store one) must not be prefilled: it would
        // only fail validation as "someone other than a participant" (#532).
        if (savedContactIsSelf(prefill)) {
          prefill.emergencyContactName = "";
          prefill.emergencyContactPhone = "";
        }
        setProfile(prefill);
        setParticipants((prev) => {
          const first = prev[0];
          if (first.firstName || first.lastName || first.email) return prev;
          setSelfIndex(0);
          const next = [...prev];
          next[0] = { ...first, ...prefill };
          return next;
        });
      })
      .catch(() => {});
  }, [status]);

  // ── Derived selection / pricing ──
  const openWaves = useMemo(() => (event?.waves ?? []).filter((w) => waveIsOpen(w)), [event]);
  // `qty` is tickets, or teams on a team ticket; `people` is who those are for.
  // The price is per person either way, so a team costs price x size.
  const tierLines = useMemo(
    () =>
      openWaves
        .map((w) => {
          const qty = quantities[w.label] ?? 0;
          const teamSize = teamSizeOf(w);
          return { label: w.label, price: parseFloat(w.price || "0"), qty, teamSize, people: qty * (teamSize ?? 1) };
        })
        .filter((t) => t.qty > 0),
    [openWaves, quantities]
  );
  // People in the order: one participant form, and one entry, each.
  const totalTickets = tierLines.reduce((sum, t) => sum + t.people, 0);
  const sizeOfWave = useCallback(
    (label: string) => teamSizeOf(event?.waves?.find((w) => w.label === label)) ?? 1,
    [event]
  );

  // ── Live availability (spots left) ──
  const availByWave = useMemo(() => {
    const map: Record<string, WaveAvailability> = {};
    for (const w of availability?.waves ?? []) map[w.label] = w;
    return map;
  }, [availability]);
  // Spots left across the whole event (Infinity when uncapped or still loading).
  const eventRemaining =
    availability && availability.cap != null
      ? Math.max(0, availability.cap - availability.confirmed)
      : Infinity;
  // Tickets (or teams) left in a single tier, bounded by the event cap.
  const waveRemaining = useCallback(
    (label: string): number => {
      const w = availByWave[label];
      const tierLeft = w && w.qty != null ? Math.max(0, w.qty - w.confirmed) : Infinity;
      return Math.min(tierLeft, Math.floor(eventRemaining / sizeOfWave(label)));
    },
    [availByWave, eventRemaining, sizeOfWave]
  );
  const eventSoldOut = eventRemaining <= 0;

  const athletePaysFee = event?.feeStructure === "athlete";
  // The service fee is a share of a sale, so a free tier carries none of it —
  // mirrors calculatePlatformFee on the server (issue #308).
  const feeTotal = athletePaysFee
    ? tierLines.reduce((sum, t) => sum + (t.price > 0 ? (t.price * PLATFORM_FEE_PCT + PLATFORM_FEE_FIXED) * t.people : 0), 0)
    : 0;
  const subtotal = tierLines.reduce((sum, t) => sum + t.price * t.people, 0);

  // What the entry alone costs. The refund policy applies to the entry, never
  // to anything else, and entryPaidCents reads only these figures.
  const ticketTotal = subtotal + feeTotal;
  const total = ticketTotal;

  // A free order: tickets chosen, nothing to pay. It skips Stripe entirely and
  // is written by /api/registrations/free when the athlete confirms.
  const freeOrder = totalTickets > 0 && total === 0;
  const totalLabel = priceLabel(total);
  const tierSummary = tierLines.map(tierLineLabel).join(", ");

  // Refund position at the moment of paying, in dollars rather than in principle.
  // A free event has no policy to state — nothing is paid, so nothing comes back
  // — and both surfaces below take an empty list as "say nothing" (issue #304).
  const freeEvent = isFreeEvent(event?.waves);
  // A fully free event on Startline is an RSVP: one seat for the signed-in
  // account, no participant form and no card. A free tier on a mixed-price
  // event keeps the standard flow because there are still paid tiers.
  // A team ticket needs every member's details, so an event that sells one
  // keeps the standard flow even when it is free.
  const hasTeamTier = (event?.waves ?? []).some((w) => teamSizeOf(w) !== null);
  const freeRsvp = freeEvent && event?.registrationType === "startline" && !hasTeamTier;
  const openFreeWaves = useMemo(() => (freeRsvp ? openWaves : []), [freeRsvp, openWaves]);
  const freeRsvpWaveLabel = useMemo(() => {
    if (freeRsvpWave && openFreeWaves.some((w) => w.label === freeRsvpWave)) return freeRsvpWave;
    return openFreeWaves.length === 1 ? openFreeWaves[0].label : "";
  }, [freeRsvpWave, openFreeWaves]);
  // One free tier needs no picker, so the confirmation is the first step.
  const freeRsvpDisplayStep = freeRsvp && openFreeWaves.length === 1 ? 1 : step;

  // Check for an existing entry before offering the RSVP confirm. This is the
  // same identity and status rule the POST applies inside its transaction.
  const fetchRsvpStatus = useCallback(async (signal: AbortSignal) => {
    const response = await fetch(
      `/api/registrations/free/rsvp?eventId=${encodeURIComponent(eventId)}`,
      { signal },
    );
    if (!response.ok) throw new Error("Could not check your existing entry.");
    return await response.json() as { alreadyRegistered: boolean };
  }, [eventId]);

  const {
    data: rsvpStatus,
    loading: rsvpStatusLoading,
    error: rsvpStatusError,
    reload: reloadRsvpStatus,
  } = useApiResource<{ alreadyRegistered: boolean }>(fetchRsvpStatus, {
    key: `${eventId}:${status}`,
    enabled: status === "authenticated" && freeRsvp,
  });

  // Whether this organisation has blocked the signed-in athlete (#571). A
  // failed check lets the form through: the server refuses a blocked entry
  // whatever the page shows.
  const fetchEntryBlock = useCallback(async (signal: AbortSignal) => {
    const response = await fetch(`/api/events/${eventId}/entry-block`, { signal });
    if (!response.ok) return { blocked: false };
    return await response.json() as { blocked: boolean; message?: string };
  }, [eventId]);
  const { data: entryBlock, loading: entryBlockLoading } = useApiResource<{ blocked: boolean; message?: string }>(
    fetchEntryBlock,
    { key: `${eventId}:${status}`, enabled: status === "authenticated" },
  );
  const entryBlockPending = status === "authenticated" && !confirmed && (entryBlockLoading || !entryBlock);

  const rsvpBlocked = Boolean(rsvpStatus?.alreadyRegistered || rsvpBlockedAfterSubmit);
  // Fail closed while the answer is still pending. The extra !rsvpStatus
  // covers the render before useApiResource flips loading on for a newly
  // enabled check, which would otherwise flash the review step.
  const rsvpCheckPending =
    freeRsvp &&
    status === "authenticated" &&
    !confirmed &&
    !rsvpBlocked &&
    !rsvpStatusError &&
    (rsvpStatusLoading || !rsvpStatus);

  const accountName = profile ? `${profile.firstName} ${profile.lastName}`.trim() : "";
  const accountEmail = profile?.email ?? "";
  const freeRsvpReviewRows: ReviewRow[] = [
    { label: "Ticket", value: freeRsvpWaveLabel || "Choose a tier" },
    { label: "Name", value: accountName || "Your account" },
    { label: "Email", value: accountEmail || "Loading your account…" },
  ];
  const summaryLines = freeRsvp
    ? freeRsvpWaveLabel
      ? [{ label: freeRsvpWaveLabel, value: "Free" }]
      : []
    : tierLines.map((t) => ({
        label: tierLineLabel(t),
        value: priceLabel(t.price * t.people),
      }));

  const refundTiers = parseTiers(event?.refundTiers);
  const refundLines = freeEvent ? [] : describeTiersWithDates(refundTiers, event?.eventDate ?? "");
  // Counted the way the refund form counts it: the Sydney date.
  const daysToEvent = event ? daysUntil(event.eventDate, policyToday()) : 0;
  // A change-of-mind refund is a share of the ticket price. The booking fee is
  // never part of it (terms 3.4); only a cancelled event returns the fee.
  const refundIfCancelledNow = refundAmountCents(refundTiers, Math.round(subtotal * 100), daysToEvent) / 100;
  const refundHeadline = freeEvent
    ? ""
    : refundIfCancelledNow > 0
      ? `Cancel today and you get ${money(refundIfCancelledNow)} of the ${money(subtotal)} ticket price back. The booking fee is not refunded, and the amount drops as the event gets closer.`
      : `This event's policy does not cover a refund at this date, so treat this entry as final.`;

  const isMulti = participants.length > 1;
  const sharedContactActive = isMulti && useSharedContact;

  // Profile fields the buyer hasn't saved yet, which their own ticket can fill.
  const missingProfileFields = useMemo(
    () => (profile ? PROFILE_FIELDS.filter((f) => !profile[f]) : []),
    [profile]
  );

  const setTicketHolder = (index: number, holder: TicketHolder) => {
    if (holder === "self" && profile) {
      setParticipants((prev) => prev.map((p, i) => (i === index ? { ...createEmptyParticipant(), ...profile } : p)));
      setSelfIndex(index);
    } else if (holder === "guest" && selfIndex === index) {
      setParticipants((prev) => prev.map((p, i) => (i === index ? createEmptyParticipant() : p)));
      setSelfIndex(null);
    }
    setFieldErrors((prev) => {
      if (!prev[index]) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  // What the buyer's own ticket could add to their profile so the next
  // checkout prefills. Only fills gaps; never overwrites a saved value.
  const buildProfileUpdate = (): ProfileUpdate | null => {
    if (selfIndex == null || missingProfileFields.length === 0) return null;
    const p = participants[selfIndex];
    if (!p) return null;
    const contact = sharedContactActive
      ? { emergencyContactName: sharedEmergencyContact.name, emergencyContactPhone: sharedEmergencyContact.phone }
      : { emergencyContactName: p.emergencyContactName, emergencyContactPhone: p.emergencyContactPhone };
    const entered: Record<ProfileField, string> = {
      firstName: p.firstName, lastName: p.lastName, mobile: p.mobile,
      dateOfBirth: p.dateOfBirth, gender: p.gender, ...contact,
    };
    const body: ProfileUpdate = {};
    for (const f of missingProfileFields) {
      if (f === "firstName" || f === "lastName") continue;
      if (entered[f].trim()) body[f] = entered[f].trim();
    }
    // Name is one field on the profile; only write it when none is saved.
    if (profile && !profile.firstName && !profile.lastName) {
      const name = `${p.firstName} ${p.lastName}`.trim();
      if (name) body.name = name;
    }
    return Object.keys(body).length > 0 ? body : null;
  };

  const setQty = (label: string, delta: number) => {
    setQuantities((prev) => {
      const next = Math.max(0, (prev[label] ?? 0) + delta);
      return { ...prev, [label]: next };
    });
    setError("");
  };

  // A tier is sold out when it (or the whole event) has no confirmed capacity
  // left. Steppers can add only up to what remains in the tier, the event, and
  // the per-order maximum.
  const waveSoldOut = (label: string): boolean => {
    if (eventSoldOut || eventRemaining < sizeOfWave(label)) return true;
    const w = availByWave[label];
    return w?.qty != null && w.qty - w.confirmed <= 0;
  };
  const freeRsvpSoldOut =
    !!freeRsvpWaveLabel && (eventSoldOut || waveSoldOut(freeRsvpWaveLabel));
  const freeRsvpReady = !!freeRsvpWaveLabel && !freeRsvpSoldOut;
  const canIncrement = (label: string): boolean => {
    // One more of a team ticket adds a whole team of people.
    const size = sizeOfWave(label);
    if (totalTickets + size > MAX_REGISTRATION_PARTICIPANTS) return false;
    if (totalTickets + size > eventRemaining) return false;
    const w = availByWave[label];
    const tierLeft = w?.qty != null ? Math.max(0, w.qty - w.confirmed) : Infinity;
    return (quantities[label] ?? 0) < tierLeft;
  };

  const isLater = (index: number) => detailsLater[index] === true && isTeammateSlot(ticketTeams, index);
  const laterCount = participants.filter((_, i) => isLater(i)).length;
  const setLater = (index: number, later: boolean) => {
    setDetailsLater((prev) => prev.map((v, i) => (i === index ? later : v)));
    if (later) {
      setFieldErrors((prev) => {
        if (!prev[index]) return prev;
        const next = { ...prev };
        delete next[index];
        return next;
      });
    }
  };

  const ticketComplete = useCallback(
    (index: number) =>
      Object.keys(
        getRegistrationFormErrors(participants[index], {
          includeEmergencyContact: !sharedContactActive,
          includeWaiver: false,
        })
      ).length === 0,
    [participants, sharedContactActive]
  );

  // ── Participant handlers ──
  const updateParticipant = (index: number, field: keyof RegistrationFormData, value: string | boolean) => {
    setParticipants((prev) => prev.map((p, i) => (i === index ? { ...p, [field]: value } : p)));
    setFieldErrors((prev) => {
      const current = prev[index];
      if (!current?.[field as keyof typeof current]) return prev;
      const next = { ...prev, [index]: { ...current } };
      delete next[index][field as keyof (typeof next)[number]];
      if (Object.keys(next[index]).length === 0) delete next[index];
      return next;
    });
  };
  const updateSharedEmergencyContact = (field: "name" | "phone", value: string) => {
    setSharedEmergencyContact((prev) => ({ ...prev, [field]: value }));
    setEmergencyContactErrors((prev) => {
      const key = field === "name" ? "emergencyContactName" : "emergencyContactPhone";
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };
  const toggleSharedContact = () => {
    setUseSharedContact((v) => !v);
    setFieldErrors({});
    setEmergencyContactErrors({});
  };

  // The order as both the paid and the free endpoint want it.
  const orderPayload = useCallback(
    () => ({
      eventId,
      waveLabel: ticketWaves[0],
      turnstileToken: turnstileToken ?? undefined,
      participants: participants.map((p, i) =>
        // A member left for later sends no details: whatever was half-typed
        // into their form stays on this device.
        detailsLater[i] === true && isTeammateSlot(ticketTeams, i)
          ? { ...createEmptyParticipant(), waveLabel: ticketWaves[i], team: ticketTeams[i], detailsLater: true }
          : {
              ...p,
              waveLabel: ticketWaves[i],
              ...(ticketTeams[i] != null ? { team: ticketTeams[i] } : {}),
              // The buyer's own ticket, so their profile lists this race once
              // rather than once per ticket they paid for (#592).
              ...(i === selfIndex ? { isSelf: true } : {}),
            }),
      ...(teamNames.length > 0 && { teams: teamNames.map((name) => ({ name: normaliseTeamName(name) })) }),
      ...(sharedContactActive && { groupRegistration: true, emergencyContact: sharedEmergencyContact }),
    }),
    [eventId, ticketWaves, ticketTeams, teamNames, detailsLater, participants, sharedContactActive, sharedEmergencyContact, turnstileToken, selfIndex]
  );

  // ── Checkout (create PaymentIntent) ──
  const startCheckout = useCallback(async () => {
    setError("");
    setHoldExpired(false);
    setHoldDeadline(null);
    setProcessing(true);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orderPayload()),
      });
      const data = (await res.json()) as { clientSecret?: string; error?: string; amount?: number; holdSeconds?: number };
      if (!res.ok || !data.clientSecret) {
        setError(data.error ?? "Failed to start payment.");
        setProcessing(false);
        return;
      }
      // The checkout route returns the amount it actually created the
      // PaymentIntent for. Adopt it as the confirmed total so the figure on the
      // pay screen can never disagree with the figure on the card.
      if (typeof data.amount === "number") setServerTotal(data.amount);
      setHoldDeadline(holdDeadlineFrom(data.holdSeconds, Date.now()));
      setClientSecret(data.clientSecret);
    } catch {
      setError("Something went wrong. Please try again.");
    }
    setProcessing(false);
  }, [orderPayload]);

  // Give a held place back as soon as the athlete leaves the pay step (#639),
  // so going back to fix a detail does not leave them sold out to their own
  // hold. Best-effort: an unreleased hold still runs out on its own.
  const releaseCheckout = useCallback(async (secret: string) => {
    if (!secret) return;
    await fetch("/api/checkout/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientSecret: secret }),
      keepalive: true,
    }).catch(() => undefined);
  }, []);

  const onHoldExpired = useCallback(() => setHoldExpired(true), []);

  // The hold ran out: drop that payment and hold the place again if it is
  // still free. Waits for the release so the old hold cannot count against
  // the new one.
  const restartCheckout = useCallback(async () => {
    const stale = clientSecret;
    setClientSecret("");
    setServerTotal(null);
    await releaseCheckout(stale);
    await startCheckout();
  }, [clientSecret, releaseCheckout, startCheckout]);

  // ── Free registration (no PaymentIntent, written on confirm) ──
  // Returns the new registration id to build a reference from, or null when the
  // attempt failed and the error banner explains why.
  const submitFreeRegistration = useCallback(async (): Promise<string | null> => {
    setError("");
    try {
      const res = await fetch("/api/registrations/free", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Only reachable from the review step's confirm button, which needs the
        // terms box ticked.
        body: JSON.stringify({ ...orderPayload(), acceptedTerms: true }),
      });
      const data = (await res.json()) as { registrationIds?: string[]; error?: string };
      if (!res.ok || !data.registrationIds?.length) {
        setError(data.error ?? "Failed to complete registration.");
        return null;
      }
      return data.registrationIds[0];
    } catch {
      setError("Something went wrong. Please try again.");
      return null;
    }
  }, [orderPayload]);

  // ── Free RSVP (signed-in, account is the attendee) ──
  // The request carries only the tier and the terms acceptance. The server
  // reads the name and email from the session, so nothing here can change who
  // the registration belongs to.
  const submitFreeRsvp = useCallback(async (): Promise<string | null> => {
    setError("");
    if (!freeRsvpWaveLabel) {
      setError("Choose a ticket first.");
      return null;
    }
    try {
      const res = await fetch("/api/registrations/free/rsvp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId,
          waveLabel: freeRsvpWaveLabel,
          acceptedTerms: true,
          turnstileToken: turnstileToken ?? undefined,
        }),
      });
      const data = (await res.json()) as {
        registrationIds?: string[];
        error?: string;
        email?: string;
        reason?: "capacity" | "duplicate";
      };
      if (res.status === 401) {
        setError("Please sign in again to RSVP.");
        setIsSignInOpen(true);
        return null;
      }
      if (!res.ok && data.reason === "duplicate") {
        setRsvpBlockedAfterSubmit(true);
        return null;
      }
      if (!res.ok || !data.registrationIds?.length) {
        setError(data.error ?? "Failed to complete RSVP.");
        return null;
      }
      rsvpEmailRef.current = data.email ?? "";
      return data.registrationIds[0];
    } catch {
      setError("Something went wrong. Please try again.");
      return null;
    }
  }, [eventId, freeRsvpWaveLabel, turnstileToken]);

  // ── Step navigation ──
  const goToTicket = () => {
    setStep(0);
    setError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const goToDetails = () => {
    if (!event || totalTickets === 0) return;
    // One ticket slot per person, in tier display order. A team ticket adds a
    // slot for every member, all pointing at the same team.
    const nextWaves: string[] = [];
    const nextTeams: (number | undefined)[] = [];
    let teamCount = 0;
    for (const wave of event.waves) {
      if (!waveIsOpen(wave)) continue;
      const size = teamSizeOf(wave);
      for (let i = 0; i < (quantities[wave.label] ?? 0); i++) {
        const team = size ? teamCount++ : undefined;
        for (let m = 0; m < (size ?? 1); m++) {
          nextWaves.push(wave.label);
          nextTeams.push(team);
        }
      }
    }
    // Names already typed stay with their team position.
    setTeamNames((prev) => Array.from({ length: teamCount }, (_, i) => prev[i] ?? ""));
    setTeamNameErrors({});
    setTicketTeams(nextTeams);
    const kept = matchPreviousTickets(participants.length, ticketWaves, nextWaves);
    setParticipants((prev) => reconcileParticipants(prev, ticketWaves, nextWaves));
    // A teammate starts as "add details later": the buyer only has to name
    // themselves. A slot that keeps its earlier choice keeps it.
    setDetailsLater(nextWaves.map((_, i) => {
      if (!isTeammateSlot(nextTeams, i)) return false;
      const from = kept[i];
      return from != null ? detailsLater[from] ?? true : true;
    }));
    // The buyer's own ticket follows its details; if it was dropped, none is theirs.
    if (selfIndex != null) {
      const moved = kept.indexOf(selfIndex);
      setSelfIndex(moved >= 0 ? moved : null);
    }
    setTicketWaves(nextWaves);
    setFieldErrors({});
    setEmergencyContactErrors({});
    setOpenTicket(0);
    setStep(1);
    setError("");
    void releaseCheckout(clientSecret);
    setClientSecret("");
    setServerTotal(null);
    setHoldDeadline(null);
    setHoldExpired(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const goToReview = () => {
    // Every team needs a name, and two teams in one order cannot share it.
    const nameErrors: Record<number, string> = {};
    const seenNames = new Set<string>();
    teamNames.forEach((raw, i) => {
      const name = normaliseTeamName(raw);
      const nameError = teamNameError(name);
      if (nameError) nameErrors[i] = nameError;
      else if (seenNames.has(name.toLowerCase())) nameErrors[i] = "Another team in this order has this name";
      seenNames.add(name.toLowerCase());
    });
    setTeamNameErrors(nameErrors);
    // Members left for later have nothing to check yet.
    const namedIndexes = participants.map((_, i) => i).filter((i) => !isLater(i));
    const { errors: namedErrors, emergencyContactErrors: ecErrors, firstMessage } = validateParticipants(
      namedIndexes.map((i) => participants[i]),
      {
        groupRegistration: sharedContactActive,
        sharedEmergencyContact: sharedContactActive ? sharedEmergencyContact : undefined,
        includeWaiver: false,
      },
    );
    const errors: typeof namedErrors = {};
    for (const [k, v] of Object.entries(namedErrors)) errors[namedIndexes[Number(k)]] = v;
    setFieldErrors(errors);
    setEmergencyContactErrors(ecErrors);
    if (firstMessage || Object.keys(nameErrors).length > 0) {
      setError("Please fix the highlighted fields.");
      const firstInvalid = participants.findIndex((_, i) => errors[i]);
      if (firstInvalid >= 0) setOpenTicket(firstInvalid);
      requestAnimationFrame(() => {
        document.querySelector("[data-invalid]")?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setError("");
    setStep(2);
    window.scrollTo({ top: 0, behavior: "smooth" });
    // A free order has no PaymentIntent to prepare — the review step renders
    // straight away and the registration is written when they confirm.
    if (!freeOrder) startCheckout();
  };
  const goToNextTicket = (index: number) => {
    if (isLater(index)) {
      setOpenTicket(index + 1);
      return;
    }
    const errors = getRegistrationFormErrors(participants[index], {
      includeEmergencyContact: !sharedContactActive,
      includeWaiver: false,
    });
    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, [index]: errors }));
      requestAnimationFrame(() => {
        document.querySelector("[data-invalid]")?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setOpenTicket(index + 1);
  };
  // `reference` is the PaymentIntent id on a paid order, the first registration
  // id on a free one. Either way it is only ever shown back to the athlete.
  const onConfirmed = (reference: string) => {
    const ref = "SL-" + reference.replace(/[^a-zA-Z0-9]/g, "").slice(-6).toUpperCase();
    setProfileOffer(freeRsvp ? null : buildProfileUpdate());
    setConfirmed({
      ref,
      email: rsvpEmailRef.current || profile?.email || participants[0].email,
      tierSummary: freeRsvp ? freeRsvpWaveLabel : tierSummary,
      count: freeRsvp ? 1 : participants.length,
      // The server's own total where it gave one, so the receipt can never
      // disagree with what the card was charged.
      amount: freeRsvp ? "Free" : serverTotal != null ? priceLabel(serverTotal) : totalLabel,
      free: freeRsvp || freeOrder,
      later: freeRsvp ? 0 : laterCount,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Someone else's ticket says which email reaches their profile (#592). A
  // signed-in buyer's own ticket is "Me"; on a guest checkout the first ticket
  // is the buyer's.
  const guestEmailHint = (index: number) => {
    const isBuyers = status === "authenticated" && profile ? index === selfIndex : index === 0;
    return isBuyers ? undefined : GUEST_EMAIL_HINT;
  };

  // ── Signed-in: whose ticket this is ──
  const renderTicketHolder = (index: number) => {
    if (status !== "authenticated" || !profile) return null;
    const isSelf = selfIndex === index;
    return (
      <TicketHolderToggle
        value={isSelf ? "self" : "guest"}
        onChange={(holder) => setTicketHolder(index, holder)}
        selfTakenBy={selfIndex != null && !isSelf ? selfIndex : null}
      />
    );
  };

  // ── Review rows ──
  const reviewRows: ReviewRow[] = useMemo(() => {
    const rows: ReviewRow[] = tierLines.map((t) => ({
      label: tierLineLabel(t),
      value: priceLabel(t.price * t.people),
    }));
    if (participants.length === 1) {
      const p = participants[0];
      rows.push({ label: "Name", value: `${p.firstName} ${p.lastName}`.trim() });
      rows.push({ label: "Email", value: p.email });
      rows.push({ label: "Date of birth", value: p.dateOfBirth || "—" });
      rows.push({ label: "Gender", value: p.gender || "—" });
      if (p.estimatedFinish.trim()) rows.push({ label: "Estimated finish", value: p.estimatedFinish });
      rows.push({ label: "Emergency contact", value: `${p.emergencyContactName} · ${p.emergencyContactPhone}` });
      if (p.medicalNotes.trim()) rows.push({ label: "Medical notes", value: p.medicalNotes });
    } else {
      participants.forEach((p, i) =>
        rows.push({
          label: ticketTeams[i] != null
            ? `Team ${normaliseTeamName(teamNames[ticketTeams[i] as number])} · ${ticketWaves[i]}`
            : `Ticket ${i + 1} · ${ticketWaves[i]}`,
          value: detailsLater[i] === true && isTeammateSlot(ticketTeams, i)
            ? "Details to add later"
            : `${p.firstName} ${p.lastName}`.trim() + ` · ${p.email}`,
        })
      );
      if (sharedContactActive) {
        rows.push({ label: "Emergency contact", value: `${sharedEmergencyContact.name} · ${sharedEmergencyContact.phone}` });
      }
    }
    return rows;
  }, [participants, tierLines, ticketWaves, ticketTeams, teamNames, detailsLater, sharedContactActive, sharedEmergencyContact]);

  // ── Loading / not-found ──
  if (loading || status === "loading" || rsvpCheckPending || entryBlockPending) {
    return (
      <PageShellSkeleton maxWidth="max-w-[1100px]">
        <Skeleton className="h-3 w-28 mb-6" />
        <PageHeaderSkeleton actions={0} />
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <div className="space-y-4">
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-64 w-full rounded-2xl" />
            <Skeleton className="h-40 w-full rounded-2xl" />
          </div>
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      </PageShellSkeleton>
    );
  }
  if (!event) {
    return (
      <div className="min-h-screen bg-dark-darker flex items-center justify-center">
        <div className="text-center">
          <h1 className="font-headline text-2xl font-black italic text-light mb-2">Event not found</h1>
          <Link href="/events" className="font-headline text-xs uppercase tracking-widest text-primary hover:text-primary/80">
            Back to events
          </Link>
        </div>
      </div>
    );
  }

  const phase = getLifecyclePhase(event);
  if (phase !== "upcoming") {
    return (
      <div className="min-h-screen bg-dark-darker flex items-center justify-center px-6">
        <div className="text-center max-w-md">
          <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-3">
            {phase === "in_progress" ? "Event in progress" : "Registration closed"}
          </div>
          <h1 className="font-headline text-3xl font-black italic tracking-tighter text-light mb-3">
            {event.title}
          </h1>
          <p className="text-muted text-[14px] mb-6">
            {phase === "in_progress"
              ? "This event has started, so new entries are closed. Follow the organiser for future events."
              : "This event has finished, so it is no longer taking entries."}
          </p>
          <Link
            href={`/events/${event.id}`}
            className="inline-flex items-center gap-2 h-11 px-5 rounded-xl border border-dark-lighter text-light font-headline text-[12px] font-bold uppercase tracking-[0.12em] hover:border-primary hover:bg-dark-light transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to event
          </Link>
        </div>
      </div>
    );
  }

  if (entryBlock?.blocked && !confirmed) {
    return (
      <div className="min-h-screen bg-dark-darker flex items-center justify-center px-6">
        <div className="text-center max-w-md" data-testid="entry-blocked">
          <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-3">
            Entry unavailable
          </div>
          <h1 className="font-headline text-3xl font-black italic tracking-tighter text-light mb-3">
            {event.title}
          </h1>
          <p className="text-muted text-[14px] mb-6">
            {entryBlock.message ?? "You can't enter this event. Contact the organiser."}
          </p>
          <Link
            href={`/events/${event.id}`}
            className="inline-flex items-center gap-2 h-11 px-5 rounded-xl border border-dark-lighter text-light font-headline text-[12px] font-bold uppercase tracking-[0.12em] hover:border-primary hover:bg-dark-light transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to event
          </Link>
        </div>
      </div>
    );
  }

  // A free RSVP belongs to an account, so there is no guest path. Ask the
  // visitor to sign in instead of showing a form whose details we would ignore.
  if (freeRsvp && status !== "authenticated") {
    return (
      <div className="min-h-screen bg-dark-darker">
        <div className="max-w-[520px] mx-auto px-5 pt-24 pb-24">
          <Link
            href={`/events/${eventId}`}
            className="inline-flex items-center gap-2 font-headline text-xs font-bold uppercase tracking-widest border border-dark-lighter text-light hover:border-primary hover:text-primary px-4 py-2 rounded-full transition-colors mb-8"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to event
          </Link>
          <div className="bg-dark border border-dark-lighter rounded-[14px] p-6 text-center">
            <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-2.5">
              Free event
            </div>
            <h1 className="font-headline text-[clamp(28px,4vw,40px)] font-bold italic tracking-[-0.04em] text-light leading-[.95] mb-3">
              Sign in to<br /><span className="text-primary">RSVP.</span>
            </h1>
            <p className="text-[13px] text-muted leading-relaxed mb-6">
              This event is free. Sign in so your account is the entry — there are no extra details to fill in.
            </p>
            <button type="button" onClick={() => setIsSignInOpen(true)} className={continueBtnCls}>
              <LogIn className="w-4 h-4" /> Sign in to RSVP
            </button>
          </div>
        </div>
        <SignInModal
          isOpen={isSignInOpen}
          onClose={() => setIsSignInOpen(false)}
          onSuccess={() => {
            setIsSignInOpen(false);
            prefilledRef.current = false;
          }}
        />
      </div>
    );
  }

  const dateLabel = formatEventDate(event.eventDate, event.startTime);
  const locationLabel = formatEventPlace(event);

  // ── Confirmation screen ──
  if (confirmed) {
    return (
      <div className="min-h-screen bg-dark-darker">
        <div className="max-w-[520px] mx-auto px-5 pt-[96px] pb-[60px] text-center">
          <div className="w-[68px] h-[68px] rounded-full bg-primary/10 border-2 border-primary/40 inline-flex items-center justify-center mb-[22px]">
            <Check className="w-[30px] h-[30px] text-primary" strokeWidth={2.5} />
          </div>
          <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-2.5">You&apos;re in.</div>
          <h1 className="font-headline text-[clamp(30px,4vw,46px)] font-bold italic tracking-[-0.04em] text-light leading-[.95] mb-3.5">
            Registration<br /><span className="text-primary">confirmed.</span>
          </h1>
          <p className="text-[14px] text-muted max-w-[360px] mx-auto mb-7 leading-relaxed">
            {confirmed.count === 1 ? (
              <>Your spot in <strong className="text-light">{confirmed.tierSummary}</strong> at <strong className="text-light">{event.title}</strong> is locked in.</>
            ) : (
              <>Your <strong className="text-light">{confirmed.count} tickets</strong> to <strong className="text-light">{event.title}</strong> are locked in.</>
            )}
          </p>
          {confirmed.later > 0 && (
            <div className="mb-[22px] rounded-[14px] border border-amber-400/30 bg-amber-400/10 px-[18px] py-[14px] text-left" data-testid="team-details-later-note">
              <div className="font-headline text-[10.5px] font-bold uppercase tracking-[0.13em] text-amber-300">
                {confirmed.later === 1 ? "1 team member to add" : `${confirmed.later} team members to add`}
              </div>
              <p className="text-[13px] text-muted leading-relaxed mt-1.5">
                Their places are booked. Add their details from{" "}
                <Link href="/activity" className="text-primary hover:underline">your Activity page</Link>{" "}
                before race day. We&apos;ve emailed you a link too.
              </p>
            </div>
          )}
          <div className="bg-dark-light border border-dark-lighter rounded-[14px] px-[22px] py-[18px] mb-[26px] text-left">
            {[
              ["Reference", confirmed.ref],
              ["Event", event.title],
              ["Tickets", confirmed.tierSummary],
              ["Date", dateLabel],
              ["Venue", locationLabel],
              [confirmed.free ? "Cost" : "Amount paid", confirmed.amount],
            ].map(([l, v], i) => (
              <div key={l} className={cn("flex justify-between items-baseline gap-4 py-[11px]", i < 5 && "border-b border-white/[0.06]")}>
                <span className="text-[13px] text-muted shrink-0">{l}</span>
                <span className={cn("font-headline text-[13px] font-bold text-right max-w-[60%]", l === "Reference" ? "text-primary" : "text-light")}>{v}</span>
              </div>
            ))}
          </div>
          <div className="text-[12.5px] text-muted-dark mb-6 leading-relaxed">
            Confirmation sent to <strong className="text-muted">{confirmed.email}</strong>
          </div>
          {profileOffer && <SaveDetailsPrompt update={profileOffer} />}
          <Link
            href={`/events/${eventId}`}
            className={backBtnCls}
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to event
          </Link>
        </div>
      </div>
    );
  }

  // ── Existing RSVP gate ──
  // A live (or refund-pending) entry means there is nothing to confirm. Send
  // the athlete to the entry they already hold rather than showing a review
  // step whose only possible outcome is a 409.
  if (freeRsvp && status === "authenticated" && rsvpBlocked) {
    return (
      <div className="min-h-screen bg-dark-darker">
        <div className="max-w-[520px] mx-auto px-5 pt-24 pb-24">
          <Link
            href={`/events/${eventId}`}
            className="inline-flex items-center gap-2 font-headline text-xs font-bold uppercase tracking-widest border border-dark-lighter text-light hover:border-primary hover:text-primary px-4 py-2 rounded-full transition-colors mb-8"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to event
          </Link>
          <div
            data-testid="rsvp-existing-entry"
            className="bg-dark border border-dark-lighter rounded-[14px] p-6 text-center"
          >
            <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-2.5">
              Already registered
            </div>
            <h1 className="font-headline text-[clamp(28px,4vw,40px)] font-bold italic tracking-[-0.04em] text-light leading-[.95] mb-3">
              You&apos;re already<br /><span className="text-primary">going.</span>
            </h1>
            <p className="text-[13px] text-muted leading-relaxed mb-6">
              You already have an entry for <strong className="text-light">{event.title}</strong>.
              Open Activity to find it.
            </p>
            <Link href="/activity" className={continueBtnCls}>
              View my entry <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // A failed check must not let the athlete through to a confirm button we
  // cannot prove is safe.
  if (freeRsvp && status === "authenticated" && rsvpStatusError) {
    return (
      <div className="min-h-screen bg-dark-darker">
        <div className="max-w-[520px] mx-auto px-5 pt-24 pb-24">
          <Link
            href={`/events/${eventId}`}
            className="inline-flex items-center gap-2 font-headline text-xs font-bold uppercase tracking-widest border border-dark-lighter text-light hover:border-primary hover:text-primary px-4 py-2 rounded-full transition-colors mb-8"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to event
          </Link>
          <div
            data-testid="rsvp-check-error"
            className="bg-dark border border-dark-lighter rounded-[14px] p-6 text-center"
          >
            <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-2.5">
              Couldn&apos;t check your entry
            </div>
            <h1 className="font-headline text-[clamp(28px,4vw,40px)] font-bold italic tracking-[-0.04em] text-light leading-[.95] mb-3">
              Let&apos;s try<br /><span className="text-primary">that again.</span>
            </h1>
            <p className="text-[13px] text-muted leading-relaxed mb-6">
              We couldn&apos;t check whether you already have an entry for this event.
              Try again before you RSVP, so you don&apos;t end up with a duplicate.
            </p>
            <div className="flex flex-col items-center gap-3">
              <button type="button" onClick={() => void reloadRsvpStatus()} className={continueBtnCls}>
                Try again <ArrowRight className="w-4 h-4" />
              </button>
              <Link href="/activity" className="font-headline text-[11px] font-bold uppercase tracking-widest text-muted hover:text-primary transition-colors">
                Go to Activity
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-dark-darker">
      <div className="max-w-[1240px] mx-auto px-5 sm:px-8 pt-24 pb-24">
        <Link
          href={`/events/${eventId}`}
          className="inline-flex items-center gap-2 font-headline text-xs font-bold uppercase tracking-widest border border-dark-lighter text-light hover:border-primary hover:text-primary px-4 py-2 rounded-full transition-colors mb-8"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to event
        </Link>

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-7 items-start">
          {/* ── LEFT: form ── */}
          <div>
            <div className="mb-7">
              <div className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary mb-2.5">
                {freeRsvp ? "RSVP" : "Registration"} · {event.title}
              </div>
              <h1 className="font-headline text-[clamp(28px,3.5vw,42px)] font-bold italic tracking-[-0.04em] text-light leading-[.92]">
                {freeRsvp ? <>Save your<br /><span className="text-primary">spot.</span></> : <>Secure your<br /><span className="text-primary">spot.</span></>}
              </h1>
            </div>

            <StepRail current={freeRsvp ? (freeRsvpDisplayStep as 0 | 1 | 2) : step} variant={freeRsvp ? "rsvp" : "registration"} />

            {showTurnstile && (
              <div className="mb-4">
                <TurnstileWidget siteKey={TURNSTILE_SITE_KEY} onTokenChange={setTurnstileToken} />
              </div>
            )}

            {error && (
              <div className="mb-4 bg-red-900/30 border border-red-500/30 rounded-lg px-4 py-3 text-[13px] text-red-300">
                {error}
              </div>
            )}

            {/* ── STEP 0a: Choose a free tier ── */}
            {freeRsvpDisplayStep === 0 && freeRsvp && (
              <>
                <div className="bg-dark border border-dark-lighter rounded-[14px] p-6">
                  <div className="font-headline text-[10.5px] font-bold uppercase tracking-[0.15em] text-muted mb-4">
                    Choose your ticket
                  </div>
                  {eventSoldOut && (
                    <div className="mb-4 bg-red-900/20 border border-red-500/25 rounded-lg px-4 py-3 font-headline text-[11px] font-bold uppercase tracking-[0.13em] text-red-300">
                      This event is sold out.
                    </div>
                  )}
                  <div className="space-y-2.5" role="radiogroup" aria-label="Ticket tier">
                    {event.waves?.map((wave) => {
                      const closed = !waveIsOpen(wave);
                      const soldOut = !closed && waveSoldOut(wave.label);
                      const disabled = closed || soldOut;
                      const selected = freeRsvpWaveLabel === wave.label;
                      return (
                        <button
                          key={wave.label}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={disabled}
                          onClick={() => {
                            setFreeRsvpWave(wave.label);
                            setError("");
                          }}
                          className={cn(
                            "w-full flex items-center gap-3.5 px-[18px] py-4 rounded-xl border-2 text-left transition-colors",
                            disabled
                              ? "border-dark-lighter bg-dark-light opacity-40"
                              : selected
                                ? "border-primary bg-primary/[0.07]"
                                : "border-dark-lighter bg-dark-light hover:border-primary/50"
                          )}
                        >
                          <span
                            className={cn(
                              "w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center shrink-0",
                              selected ? "border-primary bg-primary" : "border-dark-lighter"
                            )}
                          >
                            {selected && <Check className="w-2.5 h-2.5 text-dark" strokeWidth={3} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-headline text-[14.5px] font-bold text-light">{wave.label}</span>
                            <span className="block font-headline text-[10px] uppercase tracking-[0.13em] mt-1 text-muted">
                              {closed ? "Closed" : soldOut ? "Sold out" : "One place · your account"}
                            </span>
                          </span>
                          <span className="font-headline text-[20px] font-bold italic text-primary">Free</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex justify-between items-center mt-5">
                  <Link href={`/events/${eventId}`} className={backBtnCls}>
                    <ArrowLeft className="w-3.5 h-3.5" /> Back to event
                  </Link>
                  <div className="flex items-center gap-3">
                    <span className="font-headline text-[10px] uppercase tracking-[0.15em] text-muted-dark">1 / 2</span>
                    <button
                      type="button"
                      onClick={() => {
                        setStep(1);
                        setError("");
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      disabled={!freeRsvpWaveLabel || freeRsvpSoldOut}
                      className={continueBtnCls}
                    >
                      Continue <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* ── STEP 0b: Select tickets (standard registration) ── */}
            {step === 0 && !freeRsvp && (
              <>
                <div className="bg-dark border border-dark-lighter rounded-[14px] p-6">
                  <div className="font-headline text-[10.5px] font-bold uppercase tracking-[0.15em] text-muted mb-4">
                    Choose your tickets
                  </div>
                  {eventSoldOut && (
                    <div className="mb-4 bg-red-900/20 border border-red-500/25 rounded-lg px-4 py-3 font-headline text-[11px] font-bold uppercase tracking-[0.13em] text-red-300">
                      This event is sold out.
                    </div>
                  )}
                  <div className="space-y-2.5">
                    {event.waves?.map((wave) => {
                      const closed = !waveIsOpen(wave);
                      const soldOut = !closed && waveSoldOut(wave.label);
                      const disabled = closed || soldOut;
                      const qty = disabled ? 0 : (quantities[wave.label] ?? 0);
                      const closeDate = wave.closes || wave.date;
                      const left = waveRemaining(wave.label);
                      const lowStock = !disabled && Number.isFinite(left) && left > 0 && left <= LOW_STOCK_THRESHOLD;
                      return (
                        <div
                          key={wave.label}
                          className={cn(
                            "grid grid-cols-[1fr_auto_1fr] items-center gap-3.5 px-[18px] py-4 rounded-xl border-2 transition-colors",
                            disabled
                              ? "border-dark-lighter bg-dark-light opacity-40"
                              : qty > 0
                                ? "border-primary bg-primary/[0.07]"
                                : "border-dark-lighter bg-dark-light"
                          )}
                        >
                          <div>
                            <div className="font-headline text-[14.5px] font-bold text-light">{wave.label}</div>
                            {teamSizeOf(wave) && (
                              <div className="font-headline text-[10px] uppercase tracking-[0.13em] text-muted mt-1" data-testid="register-team-size">
                                {teamSizeLabel(teamSizeOf(wave) as number)} · you enter every member
                              </div>
                            )}
                            {closed ? (
                              <div className="font-headline text-[10px] font-bold uppercase tracking-[0.13em] text-red-400 mt-1">Closed</div>
                            ) : soldOut ? (
                              <div className="font-headline text-[10px] font-bold uppercase tracking-[0.13em] text-red-400 mt-1">Sold out</div>
                            ) : (
                              <>
                                {lowStock && (
                                  <div className="font-headline text-[10px] font-bold uppercase tracking-[0.13em] text-amber-400 mt-1">
                                    Only {left} left
                                  </div>
                                )}
                                {closeDate && (
                                  <div className="font-headline text-[10px] uppercase tracking-[0.12em] text-muted-dark mt-1">
                                    Closes {closeDate}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                          {disabled ? (
                            <div />
                          ) : (
                            <div className="flex items-center gap-2 justify-self-center">
                              <button
                                type="button"
                                aria-label={`Remove one ${wave.label} ${teamSizeOf(wave) ? "team" : "ticket"}`}
                                onClick={() => setQty(wave.label, -1)}
                                disabled={qty === 0}
                                className={stepperBtnCls}
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span
                                aria-label={`${wave.label} quantity`}
                                className={cn("w-6 text-center font-headline text-[15px] font-bold tabular-nums", qty > 0 ? "text-light" : "text-muted-dark")}
                              >
                                {qty}
                              </span>
                              <button
                                type="button"
                                aria-label={`Add one ${wave.label} ${teamSizeOf(wave) ? "team" : "ticket"}`}
                                onClick={() => setQty(wave.label, 1)}
                                disabled={!canIncrement(wave.label)}
                                className={stepperBtnCls}
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          <div className={cn("justify-self-end text-right font-headline text-[24px] font-bold italic tracking-[-0.02em]", disabled ? "text-muted-dark" : "text-primary")}>
                            {priceLabel(parseFloat(wave.price || "0"))}
                            {teamSizeOf(wave) && parseFloat(wave.price || "0") > 0 && (
                              <div className="font-headline text-[9.5px] not-italic font-bold uppercase tracking-[0.13em] text-muted">
                                per person · {money(parseFloat(wave.price) * (teamSizeOf(wave) as number))} per team
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p className="font-headline text-[10px] uppercase tracking-[0.13em] text-muted-dark mt-4">
                    Mix tiers as needed · up to {MAX_REGISTRATION_PARTICIPANTS} {hasTeamTier ? "people" : "tickets"} per order
                  </p>
                </div>

                <div className="flex justify-between items-center mt-5">
                  <Link
                    href={`/events/${eventId}`}
                    className={backBtnCls}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Back to event
                  </Link>
                  <div className="flex items-center gap-3">
                    <span className="font-headline text-[10px] uppercase tracking-[0.15em] text-muted-dark">1 / 3</span>
                    <button type="button" onClick={goToDetails} disabled={totalTickets === 0} className={continueBtnCls}>
                      Continue <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* ── STEP 1a: Confirm a free RSVP ── */}
            {freeRsvpDisplayStep === 1 && freeRsvp && (
              <ReviewPayStep
                free
                rsvp
                ready={freeRsvpReady}
                clientSecret=""
                eventId={eventId}
                reviewRows={freeRsvpReviewRows}
                confirmLabel="I'm going"
                refundLines={[]}
                refundHeadline=""
                onBack={openFreeWaves.length > 1 ? () => {
                  setStep(0);
                  setError("");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                } : undefined}
                onConfirmed={onConfirmed}
                onFreeSubmit={submitFreeRsvp}
                onError={setError}
                stepLabel="2 / 2"
              />
            )}

            {/* ── STEP 1b: Your details (standard registration) ── */}
            {step === 1 && !freeRsvp && (
              <>
                {status !== "authenticated" && (
                  <button
                    type="button"
                    onClick={() => setIsSignInOpen(true)}
                    className="w-full mb-4 flex items-center justify-center gap-2 py-3 rounded-xl border border-dark-lighter text-muted hover:border-primary hover:text-primary font-headline text-[12px] font-bold uppercase tracking-[0.12em] transition-colors"
                  >
                    <LogIn className="w-4 h-4" /> Have an account? Sign in to prefill
                  </button>
                )}

                <div className="space-y-4">
                  {teamNames.length > 0 && (
                    <div className="bg-dark border border-dark-lighter rounded-[14px] p-6 space-y-4" data-testid="team-names">
                      <div className="font-headline text-[10.5px] font-bold uppercase tracking-[0.15em] text-muted">
                        {teamNames.length === 1 ? "Your team" : "Your teams"}
                      </div>
                      {teamNames.map((name, t) => {
                        const label = ticketWaves[ticketTeams.indexOf(t)];
                        const size = ticketTeams.filter((x) => x === t).length;
                        return (
                          <div key={t} data-invalid={teamNameErrors[t] ? true : undefined}>
                            <label htmlFor={`team-name-${t}`} className="block font-headline text-[10px] font-bold uppercase tracking-[0.13em] text-light mb-1.5">
                              Team name{teamNames.length > 1 ? ` ${t + 1}` : ""} <span className="text-muted-dark">· {label} · {size} people</span>
                            </label>
                            <input
                              id={`team-name-${t}`}
                              value={name}
                              maxLength={MAX_TEAM_NAME_LENGTH}
                              placeholder="e.g. Harbour Hustlers"
                              onChange={(e) => {
                                const value = e.target.value;
                                setTeamNames((prev) => prev.map((n, j) => (j === t ? value : n)));
                                setTeamNameErrors((prev) => {
                                  if (!prev[t]) return prev;
                                  const next = { ...prev };
                                  delete next[t];
                                  return next;
                                });
                              }}
                              className={cn(
                                "w-full bg-dark-light border rounded-lg px-4 py-3 text-[14px] text-light placeholder:text-muted-dark focus:outline-none focus:border-primary",
                                teamNameErrors[t] ? "border-red-500/60" : "border-dark-lighter"
                              )}
                            />
                            {teamNameErrors[t] && <p className="mt-1.5 text-[12px] text-red-400">{teamNameErrors[t]}</p>}
                          </div>
                        );
                      })}
                      <p className="text-[12.5px] text-muted leading-relaxed" data-testid="team-details-later-copy">
                        Only the first member of each team has to be filled in now. Everyone else can be
                        added later from your Activity page, or entered below if you have their details.
                        Each member gets their own confirmation email once their details are in.
                      </p>
                    </div>
                  )}
                  {!isMulti ? (
                    <>
                      <ParticipantFormSection
                        index={0}
                        title={ticketWaves[0]}
                        intro={renderTicketHolder(0)}
                        emailHint={guestEmailHint(0)}
                        participant={participants[0]}
                        errors={fieldErrors[0]}
                        onChange={(field, value) => updateParticipant(0, field, value)}
                      />
                    </>
                  ) : (
                    participants.map((participant, index) => {
                      const isOpen = openTicket === index;
                      const later = isLater(index);
                      const teammate = isTeammateSlot(ticketTeams, index);
                      const complete = !later && ticketComplete(index);
                      const hasErrors = !!fieldErrors[index];
                      const name = `${participant.firstName} ${participant.lastName}`.trim();
                      return (
                        <div
                          key={index}
                          className={cn(
                            "bg-dark border rounded-[14px] overflow-hidden transition-colors",
                            isOpen ? "border-primary/50" : hasErrors ? "border-red-500/40" : "border-dark-lighter"
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setOpenTicket(isOpen ? -1 : index)}
                            aria-expanded={isOpen}
                            className="w-full flex items-center justify-between gap-3 px-6 py-4 text-left"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className={cn(
                                  "w-[26px] h-[26px] rounded-full border-2 flex items-center justify-center shrink-0 font-headline text-[11px] font-bold transition-colors",
                                  complete
                                    ? "bg-primary border-primary text-dark"
                                    : hasErrors
                                      ? "border-red-500/60 text-red-400"
                                      : isOpen
                                        ? "border-primary text-primary"
                                        : "border-dark-lighter text-muted-dark"
                                )}
                              >
                                {complete ? <Check className="w-3.5 h-3.5" strokeWidth={3} /> : index + 1}
                              </span>
                              <div className="min-w-0">
                                <div className="font-headline text-[12px] font-bold uppercase tracking-[0.13em] text-light">
                                  {ticketTeams[index] != null ? (
                                    <>
                                      {normaliseTeamName(teamNames[ticketTeams[index] as number]) || `Team ${(ticketTeams[index] as number) + 1}`}
                                      {" · "}Member {ticketTeams.slice(0, index).filter((x) => x === ticketTeams[index]).length + 1} of {ticketTeams.filter((x) => x === ticketTeams[index]).length}
                                      {" · "}<span className="text-primary">{ticketWaves[index]}</span>
                                    </>
                                  ) : (
                                    <>Ticket {index + 1} of {participants.length} · <span className="text-primary">{ticketWaves[index]}</span></>
                                  )}
                                </div>
                                {!isOpen && (
                                  <div className={cn("text-[12px] truncate mt-0.5", complete ? "text-muted" : later ? "text-amber-300/80" : "text-muted-dark")}>
                                    {later ? "Details to add later" : complete ? `${name} · ${participant.email}` : "Not completed yet"}
                                  </div>
                                )}
                              </div>
                            </div>
                            <ChevronDown className={cn("w-4 h-4 text-muted-dark shrink-0 transition-transform", isOpen && "rotate-180")} />
                          </button>
                          {isOpen && (
                            <div className="px-6 pb-6">
                              {teammate && (
                                <div
                                  role="radiogroup"
                                  aria-label="When to add this member's details"
                                  className="inline-flex rounded-md border border-dark-lighter p-0.5 mb-4"
                                  data-testid="details-later-toggle"
                                >
                                  {([[true, "Add details later"], [false, "Enter details now"]] as const).map(([value, label]) => {
                                    const on = later === value;
                                    return (
                                      <button
                                        key={label}
                                        type="button"
                                        role="radio"
                                        aria-checked={on}
                                        onClick={() => setLater(index, value)}
                                        className={cn(
                                          "rounded px-3 py-1.5 font-headline text-[10px] font-bold uppercase tracking-widest transition-colors",
                                          on ? "bg-primary text-dark" : "text-muted hover:text-primary"
                                        )}
                                      >
                                        {label}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                              {later ? (
                                <p className="text-[13px] text-muted leading-relaxed" data-testid="details-later-note">
                                  This place is booked and paid for with your order. Add who is taking it any
                                  time before race day from your Activity page. We&apos;ll email you a link, and
                                  they get their own confirmation once their details are in.
                                </p>
                              ) : (
                                <ParticipantFormSection
                                  frameless
                                  index={index}
                                  intro={renderTicketHolder(index)}
                                  emailHint={guestEmailHint(index)}
                                  participant={participant}
                                  errors={fieldErrors[index]}
                                  hideEmergencyContact={sharedContactActive}
                                  onChange={(field, value) => updateParticipant(index, field, value)}
                                />
                              )}
                              {index < participants.length - 1 && (
                                <div className="flex justify-end mt-5">
                                  <button
                                    type="button"
                                    onClick={() => goToNextTicket(index)}
                                    className="inline-flex items-center gap-2 h-10 px-4 rounded-xl border border-dark-lighter text-light font-headline text-[11px] font-bold uppercase tracking-[0.12em] hover:border-primary hover:text-primary transition-colors"
                                  >
                                    Next ticket <ArrowRight className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}

                  {isMulti && (
                    <>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={useSharedContact}
                        onClick={toggleSharedContact}
                        className="flex items-start gap-3 text-left w-full px-1 py-1"
                      >
                        <span
                          className={cn(
                            "w-[18px] h-[18px] rounded-[5px] border-2 flex items-center justify-center shrink-0 mt-0.5 transition-colors",
                            useSharedContact ? "bg-primary border-primary" : "border-dark-lighter"
                          )}
                        >
                          {useSharedContact && <Check className="w-3 h-3 text-dark" strokeWidth={3} />}
                        </span>
                        <span className="text-[12.5px] text-muted leading-relaxed">
                          Use one emergency contact for all tickets
                        </span>
                      </button>

                      {useSharedContact && (
                        <SharedEmergencyContactSection
                          name={sharedEmergencyContact.name}
                          phone={sharedEmergencyContact.phone}
                          errors={emergencyContactErrors}
                          onChange={updateSharedEmergencyContact}
                        />
                      )}
                    </>
                  )}
                </div>

                <div className="flex justify-between items-center mt-5">
                  <button
                    type="button"
                    onClick={goToTicket}
                    className={backBtnCls}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Back
                  </button>
                  <div className="flex items-center gap-3">
                    <span className="font-headline text-[10px] uppercase tracking-[0.15em] text-muted-dark">2 / 3</span>
                    {/* Never disabled: goToReview marks every invalid field and
                        scrolls to the first one. A greyed-out button gave no
                        reason, e.g. an emergency phone matching the athlete's (#374). */}
                    <button type="button" onClick={goToReview} className={continueBtnCls}>
                      Continue <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* ── STEP 2: Review & pay ── */}
            {/* A free order goes straight to review: there is no PaymentIntent
                to wait on, and confirming writes the registration. */}
            {step === 2 && !freeRsvp && freeOrder && (
              <ReviewPayStep
                free
                clientSecret=""
                eventId={eventId}
                reviewRows={reviewRows}
                confirmLabel="Confirm registration"
                refundLines={refundLines}
                refundHeadline={refundHeadline}
                onBack={() => {
                  setError("");
                  setStep(1);
                }}
                onConfirmed={onConfirmed}
                onFreeSubmit={submitFreeRegistration}
                onError={setError}
              />
            )}

            {step === 2 && !freeRsvp && !freeOrder && (
              holdExpired ? (
                // The place held for this payment went back (#639). Nothing
                // was charged; starting again holds it afresh if it is free.
                <div data-testid="hold-expired" className="bg-dark border border-dark-lighter rounded-[14px] p-8 text-center">
                  <Timer className="w-6 h-6 text-muted mx-auto mb-3" />
                  <h2 className="font-headline text-[13px] font-bold uppercase tracking-[0.15em] text-light mb-2">
                    Your held place has expired
                  </h2>
                  <p className="text-[13px] text-muted mb-6 max-w-sm mx-auto">
                    You haven&apos;t been charged. Start again to check the place is still available.
                  </p>
                  <div className="flex flex-wrap justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        void releaseCheckout(clientSecret);
                        setClientSecret("");
                        setServerTotal(null);
                        setHoldDeadline(null);
                        setHoldExpired(false);
                        setError("");
                        setStep(1);
                      }}
                      className={backBtnCls}
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Back to details
                    </button>
                    <button type="button" onClick={restartCheckout} className={continueBtnCls}>
                      Start again <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ) : !clientSecret ? (
                error && !processing ? (
                  // Checkout could not start (e.g. the event sold out mid-session).
                  // Offer recovery instead of an endless spinner. The message is
                  // already shown in the error banner above.
                  <div className="bg-dark border border-dark-lighter rounded-[14px] p-8 text-center">
                    <p className="text-[13px] text-muted mb-6">We couldn&apos;t start your payment.</p>
                    <div className="flex flex-wrap justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => { setError(""); setStep(1); }}
                        className={backBtnCls}
                      >
                        <ArrowLeft className="w-3.5 h-3.5" /> Back to details
                      </button>
                      <button type="button" onClick={startCheckout} className={continueBtnCls}>
                        Try again <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-dark border border-dark-lighter rounded-[14px] p-6 space-y-4" role="status" aria-label="Loading payment">
                    <Skeleton className="h-5 w-40" />
                    <Skeleton className="h-12 w-full rounded-lg" />
                    <Skeleton className="h-12 w-full rounded-lg" />
                    <Skeleton className="h-12 w-full rounded-lg" />
                    <Skeleton className="h-11 w-full rounded-lg" />
                  </div>
                )
              ) : (
                <ReviewPayStep
                  free={false}
                  clientSecret={clientSecret}
                  eventId={eventId}
                  reviewRows={reviewRows}
                  confirmLabel={`Confirm & pay ${money(total)}`}
                  refundLines={refundLines}
                  refundHeadline={refundHeadline}
                  holdDeadline={holdDeadline}
                  onHoldExpired={onHoldExpired}
                  onBack={() => {
                    setError("");
                    void releaseCheckout(clientSecret);
                    setClientSecret("");
                    setServerTotal(null);
                    setHoldDeadline(null);
                    setStep(1);
                  }}
                  onConfirmed={onConfirmed}
                  onNotConfirmed={(message) => {
                    // The hold is released and this PaymentIntent is spent.
                    // Dropping it shows the "couldn't start" panel, whose Try
                    // again starts a fresh checkout and re-checks capacity.
                    setClientSecret("");
                    setServerTotal(null);
                    setHoldDeadline(null);
                    setError(message);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  onError={setError}
                />
              )
            )}
          </div>

          {/* ── RIGHT: order summary ── */}
          <OrderSummary
            eventTitle={event.title}
            dateLabel={dateLabel}
            locationLabel={locationLabel}
            coverImageUrl={event.coverImageUrl}
            lines={summaryLines}
            feeLine={
              !freeRsvp && totalTickets > 0 && athletePaysFee && feeTotal > 0
                ? { label: "Service fee", value: money(feeTotal) }
                : null
            }
            totalLabel={
              freeRsvp
                ? freeRsvpWaveLabel ? "Free" : null
                : totalTickets > 0 ? totalLabel : null
            }
            free={freeRsvp}
          />
        </div>
      </div>

      <SignInModal
        isOpen={isSignInOpen}
        onClose={() => setIsSignInOpen(false)}
        onSuccess={() => {
          setIsSignInOpen(false);
          prefilledRef.current = false;
        }}
      />
    </div>
  );
}
