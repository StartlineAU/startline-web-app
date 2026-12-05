"use client";

import { Suspense, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { Bell, UserCheck, Flag, Megaphone, Undo2, Banknote, Users, UserPlus, UserX, Ban, Medal, Star } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { UserEvent } from "@/types";
import type { PublicEvent } from "@/lib/event-types";
import { getRegisteredEventIds, fetchSavedEventIds } from "@/lib/client-lists";
import { toUserEvents } from "@/lib/user-events";
import { useApiResource } from "@/hooks/useApiResource";
import { useAuthContext } from "@/context/AuthContext";
import { firstPendingTeamPlace, parseActivityLink, unreadAnnouncementIds } from "@/lib/activity-links";
import EventCard from "@/components/EventCard";
import TicketDialog from "@/components/activity/TicketDialog";
import type { RegMeta, RegStatus } from "@/components/activity/registration-meta";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import SignInModal from "@/components/SignInModal";
import TeamMemberDetailsDialog, { type PendingTeamPlace } from "@/components/activity/TeamMemberDetailsDialog";

type FollowingOrganiser = {
  followId: string;
  id: string;
  orgName: string | null;
  logoUrl: string | null;
  followers: number;
  eventsHosted: number;
  registrations: number;
};

type UserNotif = {
  id: string;
  type?: string;
  title: string;
  body: string;
  eventId: string | null;
  read: boolean;
  createdAt: string;
};

/* One Bell on every row told you nothing about what had happened. Each type now
   gets its own silhouette - start flag, megaphone, return arrow, banknote - so
   the kind of update is readable before you read the text. Mirrors the organiser
   nav's notification tiles. */
const USER_NOTIF_STYLE: Record<string, { Icon: LucideIcon; tone: string }> = {
  WAVE_UPDATE:              { Icon: Flag,      tone: "bg-white/[0.06] text-light"   },
  ORGANISER_EVENT_LIVE:     { Icon: Megaphone, tone: "bg-primary/10 text-primary"   },
  ORGANISER_REFUND_REQUEST: { Icon: Undo2,     tone: "bg-amber-400/10 text-amber-300" },
  REFUND_PROCESSED:         { Icon: Banknote,  tone: "bg-primary/10 text-primary"   },
  TEAM_DETAILS_NEEDED:      { Icon: Users,     tone: "bg-amber-400/10 text-amber-300" },
  EVENT_ANNOUNCEMENT:       { Icon: Megaphone, tone: "bg-primary/10 text-primary"   },
  REMOVED_FROM_EVENT:       { Icon: UserX,     tone: "bg-red-400/10 text-red-300"     },
  EVENT_CANCELLED:          { Icon: Ban,       tone: "bg-red-400/10 text-red-300"     },
  REVIEW_REMINDER:          { Icon: Star,      tone: "bg-primary/10 text-primary"   },
};

/** Where a notice goes when tapped, and what its call to action says. */
function notifLink(n: UserNotif): { href: string; label: string } | null {
  if (!n.eventId) return null;
  if (n.type === "ORGANISER_EVENT_LIVE") return { href: `/events/${n.eventId}`, label: "View event" };
  // The notice only knows the event; /review finds its organiser (#637).
  if (n.type === "REVIEW_REMINDER") return { href: `/review/${encodeURIComponent(n.eventId)}`, label: "Leave a review" };
  return null;
}

const FALLBACK_NOTIF_STYLE = { Icon: Bell, tone: "bg-white/[0.06] text-muted" };

function NotificationsPanel({
  notifs,
  onMarkAllRead,
}: {
  notifs: UserNotif[];
  onMarkAllRead: () => void;
}) {
  const unread = notifs.filter((n) => !n.read).length;
  if (notifs.length === 0) return null;
  return (
    <div className="mb-9">
      <div className="flex items-center justify-between mb-3">
        <p className="inline-flex items-center gap-2 font-headline text-[11px] font-bold uppercase tracking-[0.25em] text-primary">
          <Bell className="w-3.5 h-3.5" strokeWidth={2.4} /> Updates
          {unread > 0 && (
            <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-dark text-[10px] font-black">
              {unread}
            </span>
          )}
        </p>
        {unread > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
            className="font-headline text-[11px] font-bold uppercase tracking-widest text-muted hover:text-primary transition-colors"
          >
            Mark all read
          </button>
        )}
      </div>
      <div className="scroll-slim space-y-2 max-h-[22rem] overflow-y-auto overscroll-contain pr-1">
        {notifs.map((n) => {
          const link = notifLink(n);
          const href = link?.href ?? null;
          const className = `flex items-start gap-3 rounded-xl border px-4 py-3 ${
            n.read ? "bg-dark border-dark-lighter" : "bg-primary/[0.07] border-primary/25"
          }${href ? " hover:border-primary/40 transition-colors" : ""}`;
          const { Icon, tone } = USER_NOTIF_STYLE[n.type ?? ""] ?? FALLBACK_NOTIF_STYLE;
          const inner = (
            <>
              <span className={`shrink-0 flex items-center justify-center w-8 h-8 rounded-lg ${tone}`}>
                <Icon className="w-4 h-4" strokeWidth={2.5} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-headline text-[13px] font-bold text-light">{n.title}</p>
                <p className="text-[12.5px] text-muted leading-relaxed mt-0.5">{n.body}</p>
                {link && (
                  <p className="font-headline text-[11px] font-bold uppercase tracking-widest text-primary mt-1.5">
                    {link.label}
                  </p>
                )}
              </div>
              {!n.read && <span className="shrink-0 w-2 h-2 rounded-full bg-primary mt-1.5" />}
            </>
          );
          return href ? (
            <Link key={n.id} href={href} className={className}>
              {inner}
            </Link>
          ) : (
            <div key={n.id} className={className}>
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* The card is the event and nothing else (#552): wave, bib, check-in and
   withdrawal all live on the ticket it opens. No heart either, since saving an
   event you are already entered in does nothing for you. */
function RegisteredCard({
  event,
  metas,
  newAnnouncements = 0,
  onOpenTicket,
  onAddDetails,
  onAddedToProfile,
}: {
  event: UserEvent;
  metas: RegMeta[];
  /** Unread announcement updates about this event (#625). */
  newAnnouncements?: number;
  onOpenTicket: () => void;
  onAddDetails?: (meta: RegMeta) => void;
  onAddedToProfile?: (meta: RegMeta) => void;
}) {
  const pending = metas.filter((m) => m.detailsPending && m.status === "CONFIRMED");
  const offered = metas.filter((m) => m.canAddToProfile && m.status === "CONFIRMED");
  const cardStatus = metas.length === 0
    ? "CONFIRMED"
    : metas.length === 1
      ? metas[0].status
      : "MIXED";

  return (
    <div
      className="flex flex-col"
      data-testid="registration-entry"
      data-event-id={event.id}
      data-registration-status={cardStatus}
    >
      {/* Registered interest with no entry behind it has no ticket, so it
          keeps the event page. */}
      <EventCard
        event={event}
        onOpen={metas.length > 0 ? onOpenTicket : undefined}
        hideSave
        hidePrice
      />
      {/* The announcement itself lives on the ticket; this only says there is
          one the athlete has not opened yet (#625). */}
      {newAnnouncements > 0 && metas.length > 0 && (
        <button
          type="button"
          onClick={onOpenTicket}
          className="mt-2 flex w-full items-center gap-2.5 rounded-xl border border-primary/30 bg-primary/[0.07] px-3 py-2.5 text-left hover:border-primary/50 transition-colors"
          data-testid="announcement-new"
        >
          <Megaphone className="w-4 h-4 text-primary shrink-0" strokeWidth={2.5} />
          <span className="min-w-0 flex-1 font-headline text-[11px] font-bold uppercase tracking-widest text-primary">
            {newAnnouncements === 1 ? "New announcement" : `${newAnnouncements} new announcements`}
          </span>
          <span className="shrink-0 font-headline text-[10px] font-bold uppercase tracking-widest text-muted">
            Read
          </span>
        </button>
      )}
      {/* Unnamed team places stay on the card rather than inside the ticket:
          the buyer has to act on them before race day (#541). */}
      {onAddDetails && pending.length > 0 && (
        <div
          className="mt-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5"
          role="status"
          data-testid="team-details-warning"
        >
          <div className="flex items-start gap-3">
            <Users className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" strokeWidth={2.5} />
            <div className="min-w-0">
              <p className="font-headline text-[11px] font-bold uppercase tracking-widest text-amber-300">
                {pending.length === 1
                  ? "1 team member needs their details"
                  : `${pending.length} team members need their details`}
              </p>
              <p className="text-[12px] text-muted leading-relaxed mt-1">
                Their places are paid for and held. Add who is racing before race day so the
                organiser has everyone.
              </p>
            </div>
          </div>
          <ul className="mt-2 space-y-2">
            {pending.map((meta) => (
              <li key={meta.id} className="flex items-center justify-between gap-3" data-testid="team-place-pending">
                <p className="min-w-0 truncate font-headline text-[10px] font-bold uppercase tracking-widest text-muted-dark">
                  {meta.teamName ? `Team ${meta.teamName}` : "Team place"} · {meta.athleteName}
                </p>
                <button
                  type="button"
                  onClick={() => onAddDetails(meta)}
                  className="inline-flex shrink-0 items-center gap-1.5 h-8 px-3 rounded-lg border border-primary/40 text-primary font-headline text-[10px] font-bold uppercase tracking-widest hover:bg-primary/10 transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" /> Add details
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {onAddedToProfile && offered.map((meta) => (
        <ProfileOffer key={meta.id} meta={meta} onAdded={() => onAddedToProfile(meta)} />
      ))}
      <ReviewPrompt metas={metas} />
    </div>
  );
}

/* The race is over and the athlete has not reviewed its organiser yet (#637).
   The server decides (lib/review-eligibility.ts), so the button only shows
   where the review would be accepted. */
function ReviewPrompt({ metas }: { metas: RegMeta[] }) {
  const meta = metas.find((m) => m.reviewHref);
  if (!meta?.reviewHref) return null;
  return (
    <div
      className="mt-2 rounded-xl border border-dark-lighter bg-dark-light px-3 py-2.5"
      data-testid="review-prompt"
      data-event-id={meta.eventId}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-headline text-[11px] font-bold uppercase tracking-widest text-light">
            How was it?
          </p>
          <p className="text-[12px] text-muted leading-relaxed mt-0.5 truncate">
            Your review helps other athletes choose.
          </p>
        </div>
        <Link
          href={meta.reviewHref}
          className="inline-flex shrink-0 items-center gap-1.5 h-8 px-3 rounded-lg border border-primary/40 text-primary font-headline text-[10px] font-bold uppercase tracking-widest hover:bg-primary/10 transition-colors"
        >
          <Star className="w-3.5 h-3.5" /> Leave a review
        </Link>
      </div>
    </div>
  );
}

/* An entry someone else bought under this athlete's email. Race history is
   opt-in (#598): it reaches the public profile only once the athlete says it
   is theirs. */
function ProfileOffer({ meta, onAdded }: { meta: RegMeta; onAdded: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const add = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/user/registrations/${meta.id}/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Couldn't add this race. Try again.");
        return;
      }
      onAdded();
    } catch {
      setError("Couldn't add this race. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="mt-2 rounded-xl border border-dark-lighter bg-dark-light px-3 py-2.5"
      data-testid="profile-offer"
      data-registration-id={meta.id}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-headline text-[11px] font-bold uppercase tracking-widest text-light">
            Entered by someone else
          </p>
          <p className="text-[12px] text-muted leading-relaxed mt-0.5 truncate">
            {meta.athleteName} · add it to show this race on your profile.
          </p>
        </div>
        <button
          type="button"
          onClick={add}
          disabled={busy}
          className="inline-flex shrink-0 items-center gap-1.5 h-8 px-3 rounded-lg border border-primary/40 text-primary font-headline text-[10px] font-bold uppercase tracking-widest hover:bg-primary/10 transition-colors disabled:opacity-50"
        >
          <Medal className="w-3.5 h-3.5" /> {busy ? "Adding" : "Add to my profile"}
        </button>
      </div>
      {error && <p className="text-[12px] text-red-400 mt-1.5" role="alert">{error}</p>}
    </div>
  );
}

function OrganiserCard({
  organiser,
  onUnfollow,
}: {
  organiser: FollowingOrganiser;
  onUnfollow: (followId: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function unfollow() {
    setBusy(true);
    try {
      const res = await fetch(`/api/public/organisers/${organiser.id}/follow`, {
        method: "DELETE",
      });
      if (res.ok) onUnfollow(organiser.followId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col bg-dark border border-dark-lighter rounded-2xl p-5">
      <Link href={`/organisers/${organiser.id}`} className="group flex items-center gap-4">
        <span className="relative w-14 h-14 rounded-xl overflow-hidden bg-dark-lighter shrink-0">
          {organiser.logoUrl ? (
            <Image src={organiser.logoUrl} alt={`${organiser.orgName} logo`} fill className="object-cover" sizes="56px" />
          ) : (
            <span className="w-full h-full flex items-center justify-center font-headline text-xl font-black text-primary">
              {(organiser.orgName ?? "O").charAt(0)}
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className="block font-headline text-lg font-black tracking-tighter text-light group-hover:text-primary transition-colors leading-tight truncate">
            {organiser.orgName ?? "Organiser"}
          </span>
          <span className="flex items-center gap-2 mt-1 font-headline text-[10px] font-medium uppercase tracking-widest text-muted">
            <span>{organiser.followers} followers</span>
            <span className="text-muted-dark">·</span>
            <span>{organiser.eventsHosted} events</span>
          </span>
        </span>
      </Link>
      <button
        type="button"
        onClick={unfollow}
        disabled={busy}
        className="mt-4 inline-flex items-center justify-center gap-2 h-10 rounded-xl border border-dark-lighter text-muted hover:text-light hover:border-primary/50 font-headline text-[11px] font-bold uppercase tracking-widest transition-colors"
      >
        <UserCheck className="w-4 h-4" />
        {busy ? "Unfollowing..." : "Unfollow"}
      </button>
    </div>
  );
}

function ActivitySkeleton() {
  return (
    <div className="space-y-5 py-2" role="status" aria-label="Loading" data-testid="activity-skeleton">
      <div
        className="grid gap-5"
        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}
      >
        {[0, 1, 2].map((i) => (
          <div key={i} className="bg-dark border border-dark-lighter rounded-2xl overflow-hidden">
            <Skeleton className="h-40 w-full rounded-none" />
            <div className="p-4 space-y-3">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-8 w-full rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EmptyState({ tab }: { tab: "registered" | "saved" | "following" }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-3">
      <p className="font-headline text-xl font-black tracking-tighter text-light">
        Nothing here yet.
      </p>
      <p className="font-headline text-sm text-light text-center max-w-xs leading-relaxed">
        {tab === "registered"
          ? "Register your interest in events to see them here."
          : tab === "saved"
            ? "Save events with the heart icon to find them later."
            : "Follow organisers to keep up with their upcoming events."}
      </p>
      <Link
        href="/events"
        className="mt-3 inline-flex items-center h-[46px] px-6 rounded-xl bg-machined text-dark font-headline text-[13px] font-black uppercase tracking-[0.12em] shadow-machined hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-0 active:translate-y-0 active:shadow-none transition-all duration-150"
      >
        Find Events
      </Link>
    </div>
  );
}

function ActivityContent() {
  const searchParams = useSearchParams();
  // An email links to one entry: its ticket, or (#622) its team places still
  // waiting for a member's details.
  const link = parseActivityLink(searchParams);
  const linkedEventId = link?.eventId ?? null;
  const { status } = useAuthContext();
  const [activeTab, setActiveTab] = useState<"registered" | "saved" | "following">("registered");
  // A confirmation email links straight to the entry it is about. Dismissing
  // that ticket by id means a refresh or a different card cannot reopen it.
  const [dismissedEventId, setDismissedEventId] = useState<string | null>(null);
  const [signInOpen, setSignInOpen] = useState(false);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [registeredIds, setRegisteredIds] = useState(() => getRegisteredEventIds());
  const [following, setFollowing] = useState<FollowingOrganiser[]>([]);
  const [regMeta, setRegMeta] = useState<Record<string, RegMeta[]>>({});
  const [now, setNow] = useState(() => new Date());
  // The saved list, registrations and follows come from the account fetch,
  // which only starts once auth resolves. Until it lands every list is empty,
  // so without this the page showed "nothing here yet" before the real entries
  // appeared (#514).
  const [accountLoaded, setAccountLoaded] = useState(false);
  const [notifs, setNotifs] = useState<UserNotif[]>([]);
  const [refundTarget, setRefundTarget] = useState<{ meta: RegMeta; title: string } | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [refundError, setRefundError] = useState("");
  const [ticketTarget, setTicketTarget] = useState<{ eventId: string; title: string } | null>(null);
  const [detailsTarget, setDetailsTarget] = useState<PendingTeamPlace | null>(null);

  /** Opening a ticket shows its announcements, so they stop counting as new. */
  const markAnnouncementsSeen = (eventId: string) => {
    const ids = unreadAnnouncementIds(notifs, eventId);
    if (ids.length === 0) return;
    setNotifs((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, read: true } : n)));
    fetch("/api/user/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }).catch(() => {});
  };

  /** Close whichever ticket is open, and don't re-open the email's link. */
  const closeTicket = () => {
    if (activeTicket) markAnnouncementsSeen(activeTicket.eventId);
    if (linkedEventId) setDismissedEventId(linkedEventId);
    setTicketTarget(null);
  };

  /** An explicit card click wins over the linked ticket, and retires that link. */
  const openTicket = (eventId: string, title: string) => {
    if (linkedEventId) setDismissedEventId(linkedEventId);
    markAnnouncementsSeen(eventId);
    setTicketTarget({ eventId, title });
  };

  /** Same for a team place: an explicit choice retires the email's link. */
  const openDetails = (place: PendingTeamPlace) => {
    if (linkedEventId) setDismissedEventId(linkedEventId);
    setDetailsTarget(place);
  };

  const closeDetails = () => {
    if (linkedEventId) setDismissedEventId(linkedEventId);
    setDetailsTarget(null);
  };

  const confirmRefund = async () => {
    if (!refundTarget) return;
    setRefunding(true);
    setRefundError("");
    try {
      const res = await fetch(`/api/user/registrations/${refundTarget.meta.id}/refund-request`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRefundError(json.error ?? "Could not withdraw your entry.");
        return;
      }
      const { eventId } = refundTarget.meta;
      // Take the server's frozen snapshot rather than keeping the local estimate,
      // so the card shows exactly what was recorded against the entry.
      setRegMeta((prev) => ({
        ...prev,
        [eventId]: (prev[eventId] ?? []).map((entry) =>
          entry.id === refundTarget.meta.id
            ? {
                ...entry,
                status: (json.status === "REFUNDED" ? "REFUNDED" : "REFUND_REQUESTED") as RegStatus,
                refundAmountCents: json.refundAmountCents ?? entry.refundAmountCents ?? 0,
                refundPercent: json.refundPercent ?? entry.refundPercent ?? 0,
                outsidePolicy: json.outsidePolicy ?? entry.outsidePolicy ?? false,
              }
            : entry
        ),
      }));
      setRefundTarget(null);
    } catch {
      setRefundError("Could not withdraw your entry. Check your connection.");
    } finally {
      setRefunding(false);
    }
  };


  const markAllRead = () => {
    setNotifs((prev) => prev.map((n) => ({ ...n, read: true })));
    fetch("/api/user/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }).catch(() => {});
  };

  const fetchEvents = useCallback(async (signal: AbortSignal) => {
    const ids = Array.from(new Set([...savedIds, ...registeredIds].filter(Boolean)));
    const key = [...ids].sort().join(",");
    if (ids.length === 0) return { key, events: [] };

    // The event listing API caps one request; chunk an unusually long list so a
    // visitor who saved many events still sees all of them.
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));

    const pages = await Promise.all(
      chunks.map((chunk) =>
        fetch(`/api/events?ids=${encodeURIComponent(chunk.join(","))}`, { signal })
          .then((response) => (response.ok ? response.json() : { events: [] }))
          .then((data: { events?: PublicEvent[] }) => data.events ?? []),
      ),
    );
    const found = pages.flat();
    const byId = new Map(found.map((event) => [event.id, event]));
    return { key, events: toUserEvents(ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))) };
  }, [savedIds, registeredIds]);

  const eventKey = Array.from(new Set([...savedIds, ...registeredIds].filter(Boolean))).sort().join(",");
  const { data: loaded, loading: eventsLoading } = useApiResource<{ key: string; events: UserEvent[] }>(
    fetchEvents,
    { key: eventKey },
  );
  const events = loaded?.events ?? [];
  // The hook only flips `loading` in an effect, so the render where the ids
  // change still holds the previous (often empty) result. Comparing keys
  // keeps that one render on the skeleton too.
  const eventsStale = loaded?.key !== eventKey;
  // A signed-out visitor has only the local list, so there is nothing to wait for.
  const accountPending = status === "loading" || (status === "authenticated" && !accountLoaded);
  const listsLoading = accountPending || eventsLoading || eventsStale;

  // The address in a confirmation email names the event, so the athlete lands
  // on their own ticket once the account's entries have loaded. An explicit
  // card click still wins, and closing the ticket retires the link for this id.
  const linkedEvent = linkedEventId
    ? events.find((event) => String(event.id) === linkedEventId)
    : undefined;
  const linkLive =
    !!linkedEventId && linkedEventId !== dismissedEventId && status === "authenticated" && accountLoaded;
  // The team details email (#622) lands on the first place still to name.
  // Once every place is named the same link just opens the ticket.
  const linkedPlace =
    linkLive && link?.intent === "team-details"
      ? firstPendingTeamPlace(regMeta[link.eventId] ?? [], link.eventId)
      : null;
  const linkedDetails: PendingTeamPlace | null = linkedPlace
    ? {
        id: linkedPlace.id,
        athleteName: linkedPlace.athleteName,
        teamName: linkedPlace.teamName,
        eventTitle: linkedEvent?.title ?? "",
      }
    : null;
  const linkedTicket =
    linkLive && linkedEventId && !linkedPlace
      ? { eventId: linkedEventId, title: linkedEvent?.title ?? "" }
      : null;
  const activeTicket = ticketTarget ?? linkedTicket;
  const activeDetails = detailsTarget ?? linkedDetails;

  useEffect(() => {
    if (status !== "authenticated") return;
    let cancelled = false;

    Promise.all([
      fetchSavedEventIds(),
      fetch("/api/user/following").then(r => r.ok ? r.json() : null),
      fetch("/api/user/notifications").then(r => r.ok ? r.json() : null),
      fetch("/api/user/registrations").then(r => r.ok ? r.json() : null),
    ])
      .then(([ids, followingData, notifData, regData]) => {
        if (cancelled) return;
        setSavedIds(ids);
        if (followingData?.organisers) setFollowing(followingData.organisers);
        if (Array.isArray(notifData?.notifications)) setNotifs(notifData.notifications);
        if (regData?.registrations) {
          const meta: Record<string, RegMeta[]> = {};
          const regIds: string[] = [];
          for (const r of regData.registrations as RegMeta[]) {
            const entry: RegMeta = {
              id: r.id,
              eventId: r.eventId,
              status: r.status,
              athleteName: r.athleteName,
              wave: r.wave,
              bibNumber: r.bibNumber,
              checkedInAt: r.checkedInAt ?? null,
              checkInState: r.checkInState,
              checkInOpensAt: r.checkInOpensAt ?? null,
              checkInClosesAt: r.checkInClosesAt ?? null,
              timeZone: r.timeZone,
              paidCents: r.paidCents ?? 0,
              refundAmountCents: r.refundAmountCents ?? 0,
              refundPercent: r.refundPercent ?? 0,
              outsidePolicy: r.outsidePolicy ?? false,
              teamName: r.teamName ?? null,
              detailsPending: r.detailsPending === true,
              eventCancelled: r.eventCancelled === true,
              onProfile: r.onProfile === true,
              canAddToProfile: r.canAddToProfile === true,
              ownEntry: r.ownEntry === true,
              canRefund: r.canRefund === true,
              eventEnded: r.eventEnded === true,
              reviewHref: typeof r.reviewHref === "string" ? r.reviewHref : null,
            };
            (meta[r.eventId] ??= []).push(entry);
            regIds.push(r.eventId);
          }
          setRegMeta(meta);
          if (regIds.length > 0) {
            setRegisteredIds((prev) => Array.from(new Set([...prev, ...regIds])));
          }
        }
      })
      .finally(() => {
        if (!cancelled) setAccountLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [status]);

  function onStorage(e: StorageEvent) {
    if (e.key === "startline_registered_interest") {
      setRegisteredIds(getRegisteredEventIds());
    }
  }
  function onLocalChange() {
    setRegisteredIds(getRegisteredEventIds());
  }

  useEffect(() => {
    window.addEventListener("storage", onStorage);
    window.addEventListener("startline-lists-changed", onLocalChange);
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("startline-lists-changed", onLocalChange);
      window.clearInterval(timer);
    };
  }, []);

  const savedEvents = events.filter((e) => savedIds.includes(String(e.id)));
  const metasFor = (eventId: string) => regMeta[eventId] ?? [];
  const confirmedMetas = (eventId: string) =>
    metasFor(eventId).filter((meta) => meta.status === "CONFIRMED");
  const withdrawnMetas = (eventId: string) =>
    metasFor(eventId).filter((meta) => meta.status !== "CONFIRMED");

  const registeredEvents = events.filter((e) => {
    const id = String(e.id);
    return registeredIds.includes(id) && (metasFor(id).length === 0 || confirmedMetas(id).length > 0);
  });
  // Withdrawn and refunded entries stay in Activity so the athlete can see what
  // happened to them, but they are no longer live registrations and must not
  // count in the Registered badge.
  const withdrawnEvents = events.filter((e) => {
    const id = String(e.id);
    return registeredIds.includes(id) && withdrawnMetas(id).length > 0;
  });

  const tabCounts = {
    registered: registeredEvents.length,
    saved: savedEvents.length,
    following: following.length,
  };
  const tabLabels: Record<string, string> = {
    registered: "Registered",
    saved: "Saved",
    following: "Following",
  };

  // The email's link is about a private entry, so a signed-out visitor is
  // asked to sign in before the ticket opens. Social sign-in returns to this
  // same address, so the id survives the round trip. The team details email
  // (#622) uses the same gate, and lands on the team places once signed in.
  if (link && status === "unauthenticated") {
    const forTeam = link.intent === "team-details";
    return (
      <main className="min-h-screen bg-dark-darker">
        <div className="max-w-[1440px] mx-auto px-6 pt-20 pb-16">
          <div className="mb-8">
            <h1 className="font-headline text-5xl sm:text-[52px] font-black tracking-tighter text-light leading-none">
              Your activity<br /><span className="text-primary">calendar.</span>
            </h1>
          </div>
          <div
            className="max-w-xl rounded-2xl border border-dark-lighter bg-dark p-7 sm:p-9 text-center"
            data-testid="activity-signin-gate"
          >
            <p className="font-headline text-[10px] font-bold uppercase tracking-[0.25em] text-primary">
              {forTeam ? "Your team" : "Your ticket"}
            </p>
            <h2 className="mt-2 font-headline text-2xl font-black tracking-tighter text-light">
              {forTeam ? "Sign in to add your team's details." : "Sign in to open this entry."}
            </h2>
            <p className="mt-3 text-[13px] text-muted leading-relaxed">
              {forTeam
                ? "Use the Startline account that bought the team places. They are held for you, and you can name each member once you are signed in."
                : "The event details, wave and bib belong to the Startline account that registered for it."}
            </p>
            <button
              type="button"
              onClick={() => setSignInOpen(true)}
              className="mt-6 inline-flex items-center justify-center h-11 px-5 rounded-xl bg-machined text-dark font-headline text-[12px] font-black uppercase tracking-[0.12em] shadow-machined hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-0 active:translate-y-0 active:shadow-none transition-all duration-150"
            >
              Sign in or create account
            </button>
          </div>
        </div>
        <SignInModal isOpen={signInOpen} onClose={() => setSignInOpen(false)} />
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-dark-darker">
      <div className="max-w-[1440px] mx-auto px-6 pt-20 pb-16">
        <div className="mb-8">
          <h1 className="font-headline text-5xl sm:text-[52px] font-black tracking-tighter text-light leading-none">
            Your activity<br /><span className="text-primary">calendar.</span>
          </h1>
        </div>

        <NotificationsPanel notifs={notifs} onMarkAllRead={markAllRead} />

        <div className="flex gap-2.5 mb-6">
          {(["registered", "saved", "following"] as const).map((id) => {
            const on = activeTab === id;
            return (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-2 px-[18px] py-2.5 rounded-full font-headline text-[12px] font-bold uppercase tracking-widest transition-all duration-150 ${
                  on
                    ? "bg-primary/10 border border-primary/40 text-primary"
                    : "bg-transparent border border-dark-lighter text-muted hover:text-light"
                }`}
              >
                {tabLabels[id]}
                <span
                  className={`font-headline text-[11px] font-bold ${on ? "text-primary" : "text-muted-dark"}`}
                >
                  {(id === "following" ? accountPending : listsLoading) ? (
                    <Skeleton className="inline-block h-3 w-3 align-middle" aria-hidden />
                  ) : (
                    tabCounts[id]
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {(activeTab === "following" ? accountPending : listsLoading) ? (
          <ActivitySkeleton />
        ) : activeTab === "following" ? (
          following.length === 0 ? (
            <EmptyState tab="following" />
          ) : (
            <div
              className="grid gap-5"
              style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}
            >
              {following.map((o) => (
                <OrganiserCard
                  key={o.followId}
                  organiser={o}
                  onUnfollow={(followId) => setFollowing((prev) => prev.filter((x) => x.followId !== followId))}
                />
              ))}
            </div>
          )
        ) : activeTab === "registered" ? (
          <>
            {registeredEvents.length === 0 ? (
              <EmptyState tab="registered" />
            ) : (
              <div
                className="grid gap-5"
                style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}
              >
                {registeredEvents.map((event) => (
                  <RegisteredCard
                    key={event.id}
                    event={event}
                    metas={confirmedMetas(String(event.id))}
                    newAnnouncements={unreadAnnouncementIds(notifs, String(event.id)).length}
                    onOpenTicket={() => openTicket(String(event.id), event.title)}
                    onAddDetails={(meta) =>
                      openDetails({
                        id: meta.id,
                        athleteName: meta.athleteName,
                        teamName: meta.teamName,
                        eventTitle: event.title,
                      })
                    }
                    onAddedToProfile={(added) =>
                      setRegMeta((prev) => ({
                        ...prev,
                        [added.eventId]: (prev[added.eventId] ?? []).map((m) =>
                          m.id === added.id ? { ...m, onProfile: true, canAddToProfile: false } : m,
                        ),
                      }))
                    }
                  />
                ))}
              </div>
            )}

            {withdrawnEvents.length > 0 && (
              <section aria-labelledby="withdrawn-entries-heading" className="mt-10">
                <div className="flex items-center gap-3 mb-3">
                  <h2
                    id="withdrawn-entries-heading"
                    className="font-headline text-[11px] font-bold uppercase tracking-[0.25em] text-muted"
                  >
                    Withdrawn entries
                  </h2>
                  <span className="font-headline text-[11px] font-bold text-muted-dark">
                    {withdrawnEvents.length}
                  </span>
                </div>
                <div
                  className="grid gap-5"
                  style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}
                >
                  {withdrawnEvents.map((event) => (
                    <RegisteredCard
                      key={event.id}
                      event={event}
                      metas={withdrawnMetas(String(event.id))}
                      onOpenTicket={() => openTicket(String(event.id), event.title)}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        ) : savedEvents.length === 0 ? (
          <EmptyState tab="saved" />
        ) : (
          <div
            className="grid gap-5"
            style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}
          >
            {savedEvents.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </div>
        )}
      </div>

      <TicketDialog
        eventId={activeTicket?.eventId ?? null}
        eventTitle={activeTicket?.title ?? ""}
        metas={activeTicket ? metasFor(activeTicket.eventId) : []}
        now={now}
        onClose={closeTicket}
        onWithdraw={(meta) => {
          // One dialog at a time: the confirmation replaces the ticket.
          const title = activeTicket?.title ?? "";
          closeTicket();
          setRefundError("");
          setRefundTarget({ meta, title });
        }}
        onAddDetails={(meta) => {
          const title = activeTicket?.title ?? "";
          closeTicket();
          openDetails({
            id: meta.id,
            athleteName: meta.athleteName,
            teamName: meta.teamName,
            eventTitle: title,
          });
        }}
      />

      <TeamMemberDetailsDialog
        place={activeDetails}
        onClose={closeDetails}
        onSaved={(id, athleteName) => {
          setRegMeta((prev) => {
            const next: Record<string, RegMeta[]> = {};
            for (const [eventId, list] of Object.entries(prev)) {
              next[eventId] = list.map((m) => (m.id === id ? { ...m, athleteName, detailsPending: false } : m));
            }
            return next;
          });
          closeDetails();
        }}
      />

      <Dialog open={!!refundTarget} onOpenChange={(open) => { if (!open) setRefundTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Withdraw your entry?</DialogTitle>
            <DialogDescription>
              {refundTarget?.title}. You will come out of the start list and free your spot.
            </DialogDescription>
          </DialogHeader>

          {refundTarget && (
            <div className="space-y-3">
              <div className="rounded-md bg-dark px-4 py-3">
                <p className="font-headline text-[13px] font-bold uppercase tracking-widest text-light">
                  Free entry
                </p>
                <p className="text-[13px] text-muted leading-relaxed mt-1">
                  This entry cost nothing, so there is no refund to make. Withdrawing your entry gives
                  your spot back to the event and takes you out of the start list.
                </p>
                <p className="text-[12px] text-muted-dark leading-relaxed mt-2">
                  Paid an entry fee? Request a refund on the Refunds page.
                </p>
              </div>
            </div>
          )}

          {refundError && <p className="text-[13px] text-red-300">{refundError}</p>}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRefundTarget(null)}>Keep my spot</Button>
            <Button onClick={confirmRefund} disabled={refunding}>
              {refunding ? "Withdrawing…" : "Withdraw my entry"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}

function ActivityLoading() {
  return (
    <main className="min-h-screen bg-dark-darker">
      <div className="max-w-[1440px] mx-auto px-6 pt-20 pb-16">
        <div className="mb-8">
          <h1 className="font-headline text-5xl sm:text-[52px] font-black tracking-tighter text-light leading-none">
            Your activity<br /><span className="text-primary">calendar.</span>
          </h1>
        </div>
        <ActivitySkeleton />
      </div>
    </main>
  );
}

export default function ActivityPage() {
  return (
    <Suspense fallback={<ActivityLoading />}>
      <ActivityContent />
    </Suspense>
  );
}
