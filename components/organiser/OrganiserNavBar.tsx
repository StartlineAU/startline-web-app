"use client";

import { useState, useEffect, useRef, useCallback, startTransition } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Building2, Bell,
  Check, TriangleAlert, Menu, X, ChevronDown, ChevronRight,
  UserRound, RefreshCw, Ban, Undo2, Flag,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuthContext } from "@/context/AuthContext";
import { useSettings } from "@/context/SettingsContext";
import SignInModal from "@/components/SignInModal";
import AccountMenu from "@/components/AccountMenu";
import { customerHref } from "@/lib/portal-domains";
import { usePortalHost } from "@/lib/use-portal-host";
import { announceOrganiserEventsChanged } from "@/lib/organiser-events-changed";

type NavItem = { href: string; label: string };

const ORGANISER_NAV: NavItem[] = [
  { href: "/organiser/dashboard", label: "Dashboard" },
  { href: "/organiser/listings", label: "Listings" },
  { href: "/organiser/profile", label: "Organisation" },
  { href: "/organiser/members", label: "Members" },
  { href: "/organiser/payments", label: "Payments" },
];

interface Notification {
  id: string;
  type: "EVENT_APPROVED" | "EVENT_REJECTED" | "NEW_REGISTRATION" | "REFUND_TICKET_OVERRIDE" | "EVENT_CANCELLED" | "EVENT_FINISHED";
  title: string;
  body: string;
  eventId: string | null;
  read: boolean;
  createdAt: string;
}

function timeAgo(dateStr: string) {
  const diff  = Date.now() - new Date(dateStr).getTime();
  const mins  = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days  = Math.floor(diff / 86400000);
  if (mins < 2)   return "just now";
  if (mins < 60)  return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}

const NOTIF_STYLE: Record<Notification["type"], { Icon: LucideIcon; tone: string }> = {
  EVENT_APPROVED:   { Icon: Check,         tone: "bg-primary/10 text-primary"    },
  EVENT_REJECTED:   { Icon: TriangleAlert, tone: "bg-red-400/10 text-red-300"    },
  NEW_REGISTRATION: { Icon: UserRound,     tone: "bg-white/[0.06] text-white/70" },
  REFUND_TICKET_OVERRIDE: { Icon: Undo2,   tone: "bg-amber-400/10 text-amber-300" },
  EVENT_CANCELLED:  { Icon: Ban,           tone: "bg-red-400/10 text-red-300"    },
  EVENT_FINISHED:   { Icon: Flag,          tone: "bg-primary/10 text-primary"    },
};

const NOTIF_FALLBACK = { Icon: Bell, tone: "bg-white/[0.06] text-white/70" };

export default function OrganiserNavBar() {
  const router   = useRouter();
  const pathname = usePathname();
  const { user, status, logout } = useAuthContext();
  const { open: openSettingsModal, profileSavedAt } = useSettings();

  const [isMenuOpen,   setIsMenuOpen]   = useState(false);
  const [isUserOpen,   setIsUserOpen]   = useState(false);
  const [isNavOpen,    setIsNavOpen]    = useState(false);
  const [orgName,      setOrgName]      = useState("");
  const [orgLogo,      setOrgLogo]      = useState<string | null>(null);
  const [activeOrgId,  setActiveOrgId]  = useState<string | null>(null);
  const [role,         setRole]         = useState<string | null>(null);
  const [memberships,  setMemberships]  = useState<{ organiserId: string; organiserName: string | null; role: string; logoUrl: string | null }[]>([]);
  const [notifOpen,    setNotifOpen]    = useState(false);
  const [signInOpen,   setSignInOpen]   = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount,  setUnreadCount]  = useState(0);
  const [freshIds,     setFreshIds]     = useState<Set<string>>(new Set());

  const notifRef = useRef<HTMLDivElement>(null);
  const userRef  = useRef<HTMLDivElement>(null);
  const navRef   = useRef<HTMLDivElement>(null);
  const seenNotifIds = useRef<Set<string> | null>(null);

  const fetchOrgInfo = useCallback(async () => {
    try {
      const r = await fetch("/api/organiser/memberships");
      if (!r.ok) return;
      const data = await r.json();
      const active = data.memberships?.find((m: { organiserId: string }) => m.organiserId === data.activeOrganiserId)
        ?? data.memberships?.[0];
      startTransition(() => {
        setMemberships(data.memberships ?? []);
        setOrgName(active?.organiserName ?? "");
        setOrgLogo(active?.logoUrl ?? null);
        setActiveOrgId(active?.organiserId ?? null);
        setRole(active?.role ?? null);
      });
    } catch {}
  }, []);

  useEffect(() => {
    if (status === "authenticated") startTransition(() => fetchOrgInfo());
  }, [status, user?.sub, fetchOrgInfo, profileSavedAt]);

  const fetchNotifications = useCallback(async () => {
    try {
      const r = await fetch("/api/organiser/notifications");
      if (!r.ok) return;
      const data: { notifications: Notification[]; unreadCount: number } = await r.json();
      const seen = seenNotifIds.current;
      if (seen && data.notifications.some((n) => !seen.has(n.id))) {
        announceOrganiserEventsChanged();
      }
      seenNotifIds.current = new Set(data.notifications.map((n) => n.id));
      startTransition(() => {
        setNotifications(data.notifications);
        setUnreadCount(data.unreadCount);
      });
    } catch {}
  }, []);

  useEffect(() => {
    if (status !== "authenticated") return;
    startTransition(() => fetchNotifications());
    const interval = setInterval(() => startTransition(() => fetchNotifications()), 30_000);
    return () => clearInterval(interval);
  }, [status, user?.sub, fetchNotifications]);

  useEffect(() => {
    if (!isUserOpen && !notifOpen && !isNavOpen) return;
    const handler = (e: MouseEvent) => {
      if (userRef.current  && !userRef.current.contains(e.target as Node))  setIsUserOpen(false);
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (navRef.current   && !navRef.current.contains(e.target as Node))   setIsNavOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [isUserOpen, notifOpen, isNavOpen]);

  const handleSignOut = async () => {
    await logout();
    router.push("/");
  };

  const switchOrganiser = async (organiserId: string) => {
    try {
      await fetch("/api/organiser/switch-org", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organiserId }),
      });
    } catch {}
    setIsUserOpen(false);
    await fetchOrgInfo();
    window.location.reload();
  };

  const selectOrganisation = (organiserId: string) => {
    if (organiserId === activeOrgId) router.push("/organiser/dashboard");
    else switchOrganiser(organiserId);
  };

  const openNotifPanel = () => {
    const opening = !notifOpen;
    setNotifOpen(o => !o);
    setIsUserOpen(false);
    if (opening) setFreshIds(new Set(notifications.filter(n => !n.read).map(n => n.id)));
    if (unreadCount > 0) {
      fetch("/api/organiser/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
        .then(() => { setUnreadCount(0); setNotifications(ns => ns.map(n => ({ ...n, read: true }))); })
        .catch(() => {});
    }
  };

  const displayName = orgName || user?.email || "";
  const initial     = displayName[0]?.toUpperCase() ?? "A";
  const roleLabel   = role === "OWNER" ? "Owner" : role === "MANAGER" ? "Manager" : null;
  const homeHref    = customerHref("/", usePortalHost());

  return (
    <>
      <nav className="fixed top-0 left-0 right-0 z-50 bg-dark-darker/80 backdrop-blur-xl border-b-2 border-primary">
        <div className="flex items-center justify-between h-14 max-w-[1200px] mx-auto px-4 sm:px-6 gap-4">

          <div className="shrink-0 flex items-center gap-3 min-w-0">
            <Link href={homeHref} aria-label="Startline home" className="py-1 flex items-center gap-2">
              <Image src="/images/logo-title.svg" alt="Startline" width={110} height={28} className="h-6 w-auto" />
            </Link>
          </div>

          <div className="hidden md:flex items-center gap-0.5">
            {ORGANISER_NAV.map(({ href, label }) => {
              const isActive = href === "/organiser/listings"
                ? pathname === href || (pathname?.startsWith(href + "/") ?? false)
                : pathname?.startsWith(href) ?? false;
              return (
                <Link key={href} href={href}
                  className={`px-3 py-2 rounded-md font-headline text-[12px] font-bold uppercase tracking-widest whitespace-nowrap transition-colors duration-150
                    ${isActive ? "bg-primary/15 text-primary" : "text-white/50 hover:text-white hover:bg-white/10"}`}>
                  {label}
                </Link>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">

            <span className="hidden md:inline-flex items-center gap-1.5 font-headline text-[10px] font-bold uppercase tracking-widest text-primary/80 border border-primary/40 rounded px-1.5 py-0.5">
              <Building2 className="w-2.5 h-2.5" /> Organiser
            </span>

            {roleLabel && (
              <span className={`hidden md:inline-flex items-center font-headline text-[10px] font-bold uppercase tracking-widest rounded px-1.5 py-0.5 border
                ${role === "OWNER"
                  ? "text-primary border-primary/40"
                  : "text-white/40 border-white/15"}`}>
                {roleLabel}
              </span>
            )}

            {status === "unauthenticated" ? (
              <button
                type="button"
                onClick={() => setSignInOpen(true)}
                className="font-headline text-[12px] font-bold uppercase tracking-widest text-primary border border-primary/40 rounded-md px-3 py-1.5 hover:bg-primary/10 transition-colors"
              >
                Sign in
              </button>
            ) : (
            <>
            <div ref={notifRef} className="relative">
              <button onClick={openNotifPanel}
                className="relative flex items-center justify-center w-9 h-9 rounded-lg hover:bg-white/10 transition-colors"
                aria-label="Notifications">
                <Bell className="w-4 h-4 text-white/60" />
                {unreadCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] bg-primary text-dark font-headline font-black text-[9px] rounded-full flex items-center justify-center px-0.5 leading-none">
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[22rem] bg-dark-darker border border-primary/40 rounded-xl shadow-2xl overflow-hidden animate-fade-in">
                  <div className="flex items-center justify-between pl-3.5 pr-2 py-2 border-b border-white/[0.06]">
                    <span className="flex items-center gap-2 font-headline text-[11px] font-bold uppercase tracking-[0.2em] text-white/45">
                      Notifications
                      {notifications.length > 0 && (
                        <span className="text-[10px] tracking-widest text-white/25">{notifications.length}</span>
                      )}
                    </span>
                    {notifications.length > 0 && (
                      <button onClick={() => fetchNotifications()} aria-label="Refresh notifications" title="Refresh"
                        className="chip-sm flex items-center justify-center w-7 h-7 rounded-md text-white/30 hover:text-primary hover:bg-white/[0.06] transition-colors">
                        <RefreshCw className="w-3.5 h-3.5" strokeWidth={2.2} />
                      </button>
                    )}
                  </div>
                  <div className="scroll-slim max-h-[min(26rem,60vh)] overflow-y-auto overscroll-contain p-2 space-y-1.5">
                    {notifications.length === 0 ? (
                      <div className="px-4 py-10 text-center">
                        <Bell className="w-6 h-6 text-white/15 mx-auto mb-2.5" strokeWidth={1.8} />
                        <div className="font-headline text-[11px] uppercase tracking-[0.2em] text-white/30">No notifications yet</div>
                      </div>
                    ) : (
                      notifications.map(n => {
                        const { Icon, tone } = NOTIF_STYLE[n.type] ?? NOTIF_FALLBACK;
                        const isFresh = !n.read || freshIds.has(n.id);
                        const href    = n.eventId ? `/organiser/events/${n.eventId}/dashboard` : null;
                        const rowClass = `group flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors ${
                          isFresh ? "bg-primary/[0.07] border-primary/25" : "bg-dark border-dark-lighter"
                        }${href ? (isFresh ? " hover:border-primary/50" : " hover:border-white/25") : ""}`;
                        const inner = (
                          <>
                            <span className={`shrink-0 flex items-center justify-center w-8 h-8 rounded-lg ${tone}`}>
                              <Icon className="w-4 h-4" strokeWidth={2.5} />
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="font-headline text-[12.5px] font-bold text-white leading-snug">{n.title}</div>
                              <p className="text-[11.5px] text-white/50 leading-relaxed mt-0.5 line-clamp-2">{n.body}</p>
                              <div className="flex items-center gap-2 mt-1.5">
                                <span className="font-headline text-[10px] uppercase tracking-widest text-white/25">{timeAgo(n.createdAt)}</span>
                                {isFresh && <span className="font-headline text-[10px] font-bold uppercase tracking-widest text-primary/80">New</span>}
                              </div>
                            </div>
                            {href && (
                              <ChevronRight className="self-center shrink-0 w-4 h-4 text-white/20 group-hover:text-primary group-hover:translate-x-0.5 transition-all duration-150" strokeWidth={2.2} />
                            )}
                          </>
                        );
                        return href ? (
                          <Link key={n.id} href={href} onClick={() => setNotifOpen(false)} className={rowClass}>{inner}</Link>
                        ) : (
                          <div key={n.id} className={rowClass}>{inner}</div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div ref={userRef} className="hidden md:block relative">
              <button onClick={() => { setIsUserOpen(o => !o); setNotifOpen(false); }} data-testid="user-menu" aria-label="Account menu"
                className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/10 transition-colors">
                {orgLogo ? (
                  <Image src={orgLogo} alt="" width={28} height={28} className="w-7 h-7 rounded-lg object-cover shrink-0" />
                ) : (
                  <span className="w-7 h-7 rounded-lg bg-primary text-dark font-headline font-black italic text-sm flex items-center justify-center shrink-0">
                    {initial}
                  </span>
                )}
                <ChevronDown className={`w-3.5 h-3.5 text-white/40 transition-transform duration-200 ${isUserOpen ? "rotate-180" : ""}`} />
              </button>

              {isUserOpen && (
                <div data-testid="user-menu-panel" className="absolute right-0 top-full mt-1 pt-1 min-w-[220px] max-w-[calc(100vw-1.5rem)] bg-dark-darker border border-white/[0.05] rounded-xl shadow-2xl overflow-hidden">
                  <AccountMenu
                    variant="dropdown"
                    organisations={memberships}
                    onNavigate={() => setIsUserOpen(false)}
                    onSelectOrganisation={selectOrganisation}
                    onOpenSettings={openSettingsModal}
                    onSignOut={handleSignOut}
                  />
                </div>
              )}
            </div>
            </>
            )}

            <button onClick={() => { setIsMenuOpen(!isMenuOpen); setNotifOpen(false); }}
              className="md:hidden flex items-center justify-center w-9 h-9 rounded-lg hover:bg-white/10 transition-colors"
              aria-label="Toggle menu" aria-expanded={isMenuOpen}>
              {isMenuOpen ? <X className="w-4 h-4 text-white/70" /> : <Menu className="w-4 h-4 text-white/70" />}
            </button>
          </div>
        </div>

        {isMenuOpen && (
          <div className="md:hidden bg-dark-darker/95 backdrop-blur-xl border-t border-white/[0.05] max-h-[calc(100dvh-3.5rem)] overflow-y-auto">
            <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-1.5">
              <div className="flex items-center gap-1.5 px-4 py-2 mb-1">
                <Building2 className="w-3.5 h-3.5 text-primary" />
                <span className="font-headline text-[10px] font-bold uppercase tracking-widest text-white/30">{orgName || "Organiser"}</span>
                {roleLabel && (
                  <span className={`font-headline text-[9px] uppercase tracking-widest rounded px-1 py-0.5 border
                    ${role === "OWNER" ? "text-primary border-primary/40" : "text-white/40 border-white/15"}`}>
                    {roleLabel}
                  </span>
                )}
              </div>

              {ORGANISER_NAV.map(({ href, label }) => {
                const isActive = href === "/organiser/listings"
                  ? pathname === href || (pathname?.startsWith(href + "/") ?? false)
                  : pathname?.startsWith(href) ?? false;
                return (
                  <Link key={href} href={href} onClick={() => setIsMenuOpen(false)}
                    className={`flex items-center gap-3 px-4 py-3 rounded-lg font-headline text-[13px] font-bold uppercase tracking-widest transition-colors
                      ${isActive ? "text-white bg-white/10" : "text-white/60 hover:text-white hover:bg-white/10"}`}>
                    {label}
                  </Link>
                );
              })}

              {status === "authenticated" && (
                <>
                  <div className="border-t border-white/10 my-1.5" />
                  <AccountMenu
                    variant="list"
                    organisations={memberships}
                    onNavigate={() => setIsMenuOpen(false)}
                    onSelectOrganisation={selectOrganisation}
                    onOpenSettings={openSettingsModal}
                    onSignOut={handleSignOut}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </nav>

      <SignInModal
        isOpen={signInOpen}
        onClose={() => setSignInOpen(false)}
        onSuccess={() => router.refresh()}
      />
    </>
  );
}
