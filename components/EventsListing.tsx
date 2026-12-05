"use client";

import { useState, useMemo, useEffect, useRef, useCallback, useLayoutEffect, Suspense } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Search, MapPin, X, LayoutGrid, ChevronDown, Check, ArrowUpDown, Locate, Loader2, SlidersHorizontal } from "lucide-react";
import type { UserEvent, FilterState, EventType, AustralianState, CompetitionFormat, ExperienceLevel, SortOption } from "@/types";
import {
  EVENT_TYPE_LABELS, STATE_LABELS, STATE_OPTIONS, EVENT_TYPE_OPTIONS,
  FORMAT_OPTIONS, DATE_RANGE_OPTIONS, LEVEL_OPTIONS, SORT_OPTIONS,
  PRICE_RANGE_MIN, PRICE_RANGE_MAX,
} from "@/types";
import { toUserEvents } from "@/lib/user-events";
import type { PublicEvent } from "@/lib/event-types";
import { eventDistance, formatDistance } from "@/lib/distance";
import { selectionLabel } from "@/lib/divisions";
import { getEventCoords } from "@/lib/australia-coords";
import { locationErrorMessage } from "@/lib/geolocation";
import type { PlaceChoice } from "@/lib/geocode";
import { nextMapSelection } from "@/lib/map-events";
import { useAuthContext } from "@/context/AuthContext";
import EventMap from "@/components/EventMap";
import type { EventMapHandle } from "@/components/EventMap";
import EventCard from "@/components/EventCard";
import EventDetailView from "@/components/event/EventDetailView";
import type { EventDetailData } from "@/lib/event-detail";
import EventLocationAutocomplete from "@/components/ui/EventLocationAutocomplete";
import EventAutocomplete from "@/components/ui/EventAutocomplete";

type EventListResponse = {
  events: PublicEvent[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  suggestions: PublicEvent[];
  otherEvents: PublicEvent[];
};

const CARD_LIST = "grid grid-cols-1 gap-4";

const CARD_COLUMN_WIDTH = "w-full max-w-[340px]";

const DISCIPLINE_OPTIONS = EVENT_TYPE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const STATE_CHIP_OPTIONS  = STATE_OPTIONS.map((o) => ({ value: o.value, label: o.shortLabel }));
const FORMAT_CHIP_OPTIONS = FORMAT_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const DATE_CHIP_OPTIONS   = DATE_RANGE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

const RANGE_THUMB_CLASS =
  "range-thumb absolute inset-0 w-full h-4 appearance-none bg-transparent pointer-events-none " +
  "[&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-dark " +
  "[&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-primary [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-dark";

function pillClass(active: boolean): string {
  return `px-3.5 py-2 rounded-full font-headline text-xs font-medium uppercase tracking-widest border transition-colors whitespace-nowrap ${active ? "border-primary bg-primary text-dark" : "border-dark-lighter text-muted hover:border-primary/50 hover:text-light"}`;
}

function toggleInArray<T>(arr: T[], value: T, setArr: (v: T[]) => void) {
  setArr(arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value]);
}

function SheetSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="font-headline text-[10px] font-bold uppercase tracking-[0.2em] text-muted mb-3">{title}</h3>
      {children}
    </section>
  );
}

function FilterTrigger({
  label, active, isOpen, onToggle, panelClassName, align = "left", children, icon,
}: {
  label: string; active: boolean; isOpen: boolean; onToggle: () => void; panelClassName?: string; align?: "left" | "right"; children: React.ReactNode; icon?: React.ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null);

  useLayoutEffect(() => {
    if (!isOpen || !buttonRef.current) { setPos(null); return; }
    const rect = buttonRef.current.getBoundingClientRect();
    if (align === "right") {
      setPos({ top: rect.bottom + 8, right: window.innerWidth - rect.right });
    } else {
      setPos({ top: rect.bottom + 8, left: rect.left });
    }
  }, [isOpen, align]);

  return (
    <div className="flex-shrink-0">
      <button ref={buttonRef} onClick={onToggle}
        className={`flex items-center gap-1.5 px-3.5 py-2 rounded-full font-headline text-xs font-bold uppercase tracking-widest border transition-colors whitespace-nowrap ${active || isOpen ? "border-primary/35 bg-primary/[0.08] text-primary" : "border-transparent text-muted hover:text-light"}`}
      >
        {icon}
        {label}
        <ChevronDown className={`w-3 h-3 transition-transform duration-150 ${isOpen ? "rotate-180" : ""}`} />
      </button>
      {isOpen && pos && createPortal(
        <div data-filter-panel style={{ position: "fixed", top: pos.top, left: pos.left, right: pos.right }}
          className={`z-30 bg-dark border border-dark-lighter rounded-2xl shadow-2xl shadow-black/50 p-4 ${panelClassName ?? "w-56"}`}
        >
          {children}
        </div>,
        document.body
      )}
    </div>
  );
}

function EventsListingInner() {
  const { status } = useAuthContext();
  const [events, setEvents] = useState<UserEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextPage, setNextPage] = useState(2);
  const [suggestions, setSuggestions] = useState<UserEvent[]>([]);
  const [otherEvents, setOtherEvents] = useState<UserEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [initialCenter, setInitialCenter] = useState<{ lng: number; lat: number; zoom: number } | undefined>(undefined);
  const mapRef = useRef<EventMapHandle>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const subNavRef = useRef<HTMLDivElement>(null);
  const requestVersion = useRef(0);

  useEffect(() => {
    let cancelled = false;

    function tryProfileFallback() {
      if (status !== "authenticated") return;
      fetch("/api/user/profile")
        .then((r) => r.json())
        .then((data) => {
          if (!cancelled && data?.city && data?.state) {
            const [lat, lng] = getEventCoords(data.city, data.state);
            setInitialCenter({ lng, lat, zoom: 8 });
          }
        })
        .catch(() => {});
    }

    if (!navigator.geolocation) {
      tryProfileFallback();
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!cancelled) setInitialCenter({ lng: pos.coords.longitude, lat: pos.coords.latitude, zoom: 10 });
      },
      () => tryProfileFallback(),
      { timeout: 5000, maximumAge: 300_000 },
    );

    return () => { cancelled = true; };
  }, [status]);

  const searchParams = useSearchParams();
  const initialType = searchParams.get("type");
  const initialDivision = searchParams.get("division");
  const [selection, setSelection] = useState<{ discipline: string; division: string | null } | null>(
    initialType ? { discipline: initialType, division: initialDivision } : null);
  const [whatQuery,     setWhatQuery]     = useState(
    searchParams.get("what")
    ?? (initialType
      ? selectionLabel(EVENT_TYPE_LABELS[initialType as EventType] ?? initialType, initialDivision)
      : ""));
  const [whereQuery,    setWhereQuery]    = useState(searchParams.get("where") ?? "");
  const [searchOrigin,  setSearchOrigin]  = useState<{ lat: number; lng: number } | null>(null);
  const [isGeocoding,   setIsGeocoding]   = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [whereChoices,  setWhereChoices]  = useState<PlaceChoice[] | null>(null);
  const [typeFilters,   setTypeFilters]   = useState<EventType[]>(searchParams.get("type") ? [searchParams.get("type") as EventType] : []);
  const [stateFilters,  setStateFilters]  = useState<AustralianState[]>([]);
  const [formatFilters, setFormatFilters] = useState<CompetitionFormat[]>([]);
  const [levelFilters,  setLevelFilters]  = useState<ExperienceLevel[]>([]);
  const [priceRange,    setPriceRange]    = useState<[number, number] | null>(null);
  const [dateFilter,    setDateFilter]    = useState<FilterState["dateRange"]>("all");
  const [sortBy,        setSortBy]        = useState<SortOption>("date");
  const [openDropdown,  setOpenDropdown]  = useState<string | null>(null);
  const [mobileSearch,  setMobileSearch]  = useState(false);
  const [filterSheet,   setFilterSheet]   = useState(false);
  const [view, setView] = useState<"list" | "map">(searchParams.get("view") === "map" ? "map" : "list");
  const [mapEverViewed, setMapEverViewed] = useState(view === "map");

  const changeView = useCallback((next: "list" | "map") => {
    setView(next);
    if (next === "map") setMapEverViewed(true);
    const params = new URLSearchParams(window.location.search);
    if (next === "map") params.set("view", "map");
    else params.delete("view");
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  }, []);

  const locateMe = useCallback(() => {
    setLocationError(null);
    if (!("geolocation" in navigator)) {
      setLocationError(locationErrorMessage());
      return;
    }
    setIsGeocoding(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setSearchOrigin({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setWhereQuery("Current location");
        setLocationError(null);
        setIsGeocoding(false);
      },
      (error) => {
        setLocationError(locationErrorMessage(error.code));
        setIsGeocoding(false);
      },
      { timeout: 10000 }
    );
  }, []);

  const handleWhereSearch = useCallback(async (raw?: string) => {
    const q = (raw ?? whereQuery).trim();
    setLocationError(null);
    setWhereChoices(null);
    if (!q) { setSearchOrigin(null); return; }
    if (q.toLowerCase() === "current location") { locateMe(); return; }
    setIsGeocoding(true);
    try {
      const res = await fetch(`/api/places/resolve?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      const choices: PlaceChoice[] = data?.choices ?? [];
      if (choices.length > 0) {
        setWhereChoices(choices);
        setSearchOrigin(null);
        return;
      }
      const result = data?.result;
      if (result && typeof result.latitude === "number" && typeof result.longitude === "number") {
        setSearchOrigin({ lat: result.latitude, lng: result.longitude });
      } else {
        setSearchOrigin(null);
      }
    } catch {
      setSearchOrigin(null);
    } finally {
      setIsGeocoding(false);
    }
  }, [whereQuery, locateMe]);

  const chooseWhere = useCallback((choice: PlaceChoice) => {
    setWhereQuery(choice.label);
    setWhereChoices(null);
    void handleWhereSearch(choice.label);
  }, [handleWhereSearch]);

  const handleWhereChange = useCallback((text: string) => {
    setWhereQuery(text);
    setLocationError(null);
    setWhereChoices(null);
  }, []);

  const clearWhere = useCallback(() => {
    setWhereQuery("");
    setSearchOrigin(null);
    setLocationError(null);
    setWhereChoices(null);
  }, []);

  useEffect(() => {
    const initial = searchParams.get("where");
    if (!initial) return;
    const t = setTimeout(() => handleWhereSearch(initial), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!openDropdown) return;
    function onPointerDown(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (subNavRef.current?.contains(target)) return;
      if (target.closest("[data-filter-panel]")) return;
      setOpenDropdown(null);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpenDropdown(null);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openDropdown]);

  const filterState: FilterState = useMemo(() => ({
    types:       typeFilters,
    states:      stateFilters,
    formats:     formatFilters,
    levels:      levelFilters,
    priceRange,
    dateRange:   dateFilter,
    searchQuery: selection ? (selection.division ?? "") : whatQuery,
    originLat:   searchOrigin?.lat,
    originLng:   searchOrigin?.lng,
  }), [typeFilters, stateFilters, formatFilters, levelFilters, priceRange, dateFilter, whatQuery, selection, searchOrigin]);

  const buildRequestParams = useCallback((page: number) => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", "20");
    params.set("sort", sortBy);

    if (filterState.searchQuery) params.set("q", filterState.searchQuery);
    if (whereQuery.trim()) params.set("where", whereQuery.trim());
    if (filterState.dateRange !== "all") params.set("dateRange", filterState.dateRange);
    if (filterState.priceRange) {
      params.set("minPrice", String(filterState.priceRange[0]));
      params.set("maxPrice", String(filterState.priceRange[1]));
    }
    filterState.types.forEach((value) => params.append("type", value));
    filterState.states.forEach((value) => params.append("state", value));
    filterState.formats.forEach((value) => params.append("format", value));
    filterState.levels.forEach((value) => params.append("level", value));
    if (searchOrigin) {
      params.set("originLat", String(searchOrigin.lat));
      params.set("originLng", String(searchOrigin.lng));
    }
    return params;
  }, [filterState, whereQuery, sortBy, searchOrigin]);

  useEffect(() => {
    const version = ++requestVersion.current;
    const controller = new AbortController();

    const timer = setTimeout(() => {
      setEventsLoading(true);
      setLoadingMore(false);
      fetch(`/api/events?${buildRequestParams(1)}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() as Promise<EventListResponse> : Promise.reject(new Error(String(res.status)))))
        .then((data) => {
          if (version !== requestVersion.current) return;
          setEvents(toUserEvents(data.events ?? []));
          setTotal(data.total);
          setHasMore(data.hasMore);
          setNextPage(2);
          setSuggestions(toUserEvents(data.suggestions ?? []));
          setOtherEvents(toUserEvents(data.otherEvents ?? []));
        })
        .catch((error) => {
          if (error?.name === "AbortError" || version !== requestVersion.current) return;
          setEvents([]);
          setTotal(0);
          setHasMore(false);
          setSuggestions([]);
          setOtherEvents([]);
        })
        .finally(() => {
          if (version === requestVersion.current) setEventsLoading(false);
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [buildRequestParams]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const version = requestVersion.current;
    setLoadingMore(true);

    try {
      const res = await fetch(`/api/events?${buildRequestParams(nextPage)}`);
      if (!res.ok) return;
      const data = await res.json() as EventListResponse;
      if (version !== requestVersion.current) return;

      const next = toUserEvents(data.events ?? []);
      setEvents((previous) => {
        const seen = new Set(previous.map((event) => event.id));
        return [...previous, ...next.filter((event) => !seen.has(event.id))];
      });
      setTotal(data.total);
      setHasMore(data.hasMore);
      setNextPage((data.page ?? nextPage) + 1);
      setSuggestions(toUserEvents(data.suggestions ?? []));
      setOtherEvents(toUserEvents(data.otherEvents ?? []));
    } catch {
    } finally {
      if (version === requestVersion.current) setLoadingMore(false);
    }
  }, [buildRequestParams, hasMore, loadingMore, nextPage]);

  const displayEvents = useMemo(() => {
    if (whereChoices) return [];
    if (!searchOrigin) return events;
    return events.map((event) => {
      const distance = eventDistance(searchOrigin, event);
      return { ...event, distance: distance === null ? undefined : formatDistance(distance) };
    });
  }, [events, searchOrigin, whereChoices]);

  const handleWhatChange = useCallback((text: string) => {
    setWhatQuery(text);
    setSelection(null);
  }, [setSelection]);

  const applySelection = useCallback(
    (sel: { discipline: string; division: string | null; label: string }) => {
      setSelection({ discipline: sel.discipline, division: sel.division });
      setWhatQuery(sel.label);
      setTypeFilters([sel.discipline as EventType]);
      setMobileSearch(false);
    }, [setSelection]);

  function clearFilters() {
    setWhatQuery(""); setSelection(null); clearWhere();
    setTypeFilters([]); setStateFilters([]); setFormatFilters([]); setLevelFilters([]);
    setPriceRange(null); setDateFilter("all");
  }

  const hasActiveFilters = typeFilters.length > 0 || stateFilters.length > 0 || formatFilters.length > 0
    || levelFilters.length > 0 || !!priceRange || dateFilter !== "all" || !!whatQuery || !!whereQuery;

  interface ActiveChip { key: string; label: string; onRemove: () => void }
  const activeChips: ActiveChip[] = useMemo(() => {
    const chips: ActiveChip[] = [];
    typeFilters.forEach((t) => chips.push({ key: `type-${t}`, label: EVENT_TYPE_LABELS[t], onRemove: () => setTypeFilters(typeFilters.filter((v) => v !== t)) }));
    stateFilters.forEach((s) => chips.push({ key: `state-${s}`, label: STATE_LABELS[s], onRemove: () => setStateFilters(stateFilters.filter((v) => v !== s)) }));
    formatFilters.forEach((f) => {
      const opt = FORMAT_CHIP_OPTIONS.find((o) => o.value === f);
      chips.push({ key: `format-${f}`, label: opt?.label ?? f, onRemove: () => setFormatFilters(formatFilters.filter((v) => v !== f)) });
    });
    levelFilters.forEach((l) => {
      const opt = LEVEL_OPTIONS.find((o) => o.value === l);
      chips.push({ key: `level-${l}`, label: opt?.label ?? l, onRemove: () => setLevelFilters(levelFilters.filter((v) => v !== l)) });
    });
    if (dateFilter !== "all") {
      const opt = DATE_CHIP_OPTIONS.find((o) => o.value === dateFilter);
      chips.push({ key: "date", label: opt?.label ?? dateFilter, onRemove: () => setDateFilter("all") });
    }
    if (priceRange) {
      chips.push({
        key: "price",
        label: `$${priceRange[0]} – $${priceRange[1]}${priceRange[1] === PRICE_RANGE_MAX ? "+" : ""}`,
        onRemove: () => setPriceRange(null),
      });
    }
    return chips;
  }, [typeFilters, stateFilters, formatFilters, levelFilters, dateFilter, priceRange]);

  useEffect(() => {
    if (!filterSheet) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFilterSheet(false); };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [filterSheet]);

  const handleSelect = useCallback((id: string) => {
    setSelectedId((prev) => {
      const next = nextMapSelection(prev, id);
      if (next) {
        mapRef.current?.flyTo(next);
        mapRef.current?.stopSpin();
      }
      return next;
    });
  }, []);

  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const splitView = view === "list" && isDesktop;

  const activeId = splitView && displayEvents.length > 0
    ? (selectedId && displayEvents.some((e) => e.id === selectedId) ? selectedId : displayEvents[0].id)
    : selectedId;

  const [detail, setDetail] = useState<EventDetailData | null>(null);
  const [detailError, setDetailError] = useState(false);
  const detailCache = useRef(new Map<string, EventDetailData>());

  useEffect(() => {
    if (!splitView || !activeId) return;

    let cancelled = false;
    const cached = detailCache.current.get(activeId);
    const load = cached
      ? Promise.resolve(cached)
      : fetch(`/api/events/${activeId}/detail`)
          .then((r) => (r.ok ? r.json() as Promise<EventDetailData> : Promise.reject(new Error(String(r.status)))))
          .then((data) => { detailCache.current.set(data.event.id, data); return data; });

    load
      .then((data) => { if (!cancelled) { setDetail(data); setDetailError(false); } })
      .catch(() => { if (!cancelled) { setDetail(null); setDetailError(true); } });

    return () => { cancelled = true; };
  }, [splitView, activeId]);

  const handleListSelect = useCallback((id: string) => {
    setSelectedId(id);
    mapRef.current?.flyTo(id);
    mapRef.current?.stopSpin();
  }, []);

  const mobileViewToggle = (
    <button
      onClick={() => changeView(view === "list" ? "map" : "list")}
      data-testid={view === "list" ? "view-mode-map" : "view-mode-list"}
      className="flex-shrink-0 flex items-center gap-1.5 h-11 px-3.5 rounded-xl bg-dark border border-dark-lighter text-light font-headline text-xs font-bold uppercase tracking-widest transition-colors hover:border-primary hover:text-primary"
    >
      {view === "list"
        ? <><MapPin className="w-3.5 h-3.5" /> Map</>
        : <><LayoutGrid className="w-3.5 h-3.5" /> List</>}
    </button>
  );

  const viewToggle = (
    <div className="flex items-center gap-0.5 bg-dark rounded-xl border border-dark-lighter p-0.5 flex-shrink-0">
      <button onClick={() => changeView("map")} data-testid="view-mode-map"
        className={`flex items-center gap-1.5 px-2.5 lg:px-3 h-11 lg:h-9 rounded-lg font-headline text-xs font-bold uppercase tracking-widest transition-colors duration-150 ${view === "map" ? "bg-white/10 text-light" : "text-muted hover:text-light"}`}
      >
        <MapPin className="w-3.5 h-3.5" /> Map
      </button>
      <button onClick={() => changeView("list")} data-testid="view-mode-list"
        className={`flex items-center gap-1.5 px-2.5 lg:px-3 h-11 lg:h-9 rounded-lg font-headline text-xs font-bold uppercase tracking-widest transition-colors duration-150 ${view === "list" ? "bg-white/10 text-light" : "text-muted hover:text-light"}`}
      >
        <LayoutGrid className="w-3.5 h-3.5" /> List
      </button>
    </div>
  );

  const desktopHeader = (
    <div className="hidden lg:block px-4 pt-4 pb-2 border-b border-dark-lighter bg-dark-darker flex-shrink-0">
      <div className="flex flex-1 items-stretch gap-2">
        <div className="flex-1 px-5 py-2.5 min-w-0 flex items-center gap-1.5 bg-dark border border-dark-lighter rounded-3xl focus-within:border-primary transition-colors">
          <div className="flex-1 min-w-0">
            <span className="font-headline text-[10px] font-black uppercase tracking-widest text-primary block mb-0.5">Event</span>
            <EventAutocomplete
              value={whatQuery}
              onChange={handleWhatChange}
              onSelectCategory={applySelection}
              where={whereQuery}
              placeholder="Event name, type or keyword"
              className="search-field w-full bg-transparent text-light font-headline text-sm placeholder:text-placeholder border-0 focus:ring-0 focus:outline-none"
            />
          </div>
          {whatQuery && <button type="button" onClick={() => { setWhatQuery(""); setSelection(null); }} aria-label="Clear event search" className="text-muted hover:text-light flex-shrink-0"><X className="w-3.5 h-3.5" /></button>}
        </div>

        <div className="flex-1 px-5 py-2.5 min-w-0 flex items-center gap-1.5 bg-dark border border-dark-lighter rounded-3xl focus-within:border-primary transition-colors">
          <div className="flex-1 min-w-0">
            <span className="font-headline text-[10px] font-black uppercase tracking-widest text-primary block mb-0.5">Where</span>
            <EventLocationAutocomplete
              value={whereQuery}
              onChange={handleWhereChange}
              filter={selection}
              onSelect={(label) => handleWhereSearch(label)}
              onEnter={(q) => handleWhereSearch(q)}
              placeholder="State, city, or suburb"
              className="search-field w-full bg-transparent text-light font-headline text-sm placeholder:text-placeholder border-0 focus:ring-0 focus:outline-none"
            />
          </div>
          {isGeocoding
            ? <Loader2 data-testid="geocoding-spinner" className="w-3.5 h-3.5 text-muted animate-spin flex-shrink-0" />
            : <button type="button" onClick={locateMe} aria-label="Use my current location" title="Use my current location" className="text-muted hover:text-primary flex-shrink-0"><Locate className="w-3.5 h-3.5" /></button>}
          {whereQuery && <button type="button" onClick={clearWhere} aria-label="Clear where" className="text-muted hover:text-light flex-shrink-0"><X className="w-3.5 h-3.5" /></button>}
        </div>
      </div>
    </div>
  );

  const mobileHeader = (
    <div className="lg:hidden px-3 pt-3 flex-shrink-0">
      {mobileSearch ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 bg-dark rounded-2xl px-4 h-11 border border-dark-lighter focus-within:border-primary transition-colors">
            <Search className="w-4 h-4 text-muted flex-shrink-0" />
            <EventAutocomplete
              value={whatQuery}
              onChange={handleWhatChange}
              onSelectCategory={applySelection}
              where={whereQuery}
              autoFocus
              placeholder="Event name, type or keyword"
              className="search-field w-full bg-transparent text-light font-headline text-sm placeholder:text-placeholder border-0 focus:outline-none"
            />
            {whatQuery && <button onClick={() => { setWhatQuery(""); setSelection(null); }} aria-label="Clear event search" className="text-muted flex-shrink-0"><X className="w-4 h-4" /></button>}
          </div>
          <div className="flex items-center gap-2 bg-dark rounded-2xl px-4 h-11 border border-dark-lighter focus-within:border-primary transition-colors">
            <MapPin className="w-4 h-4 text-muted flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <EventLocationAutocomplete
                value={whereQuery}
                onChange={handleWhereChange}
                filter={selection}
                onSelect={(label) => handleWhereSearch(label)}
                onEnter={(q) => handleWhereSearch(q)}
                placeholder="City or state"
                className="search-field w-full bg-transparent text-light font-headline text-sm placeholder:text-placeholder border-0 focus:outline-none"
              />
            </div>
            {isGeocoding
              ? <Loader2 data-testid="geocoding-spinner" className="w-4 h-4 text-muted animate-spin flex-shrink-0" />
              : <button onClick={locateMe} aria-label="Use my current location" title="Use my current location" className="text-muted hover:text-primary flex-shrink-0"><Locate className="w-4 h-4" /></button>}
            {whereQuery && <button onClick={clearWhere} aria-label="Clear where" className="text-muted"><X className="w-4 h-4" /></button>}
          </div>
          <button onClick={() => setMobileSearch(false)} className="text-center font-headline text-xs uppercase tracking-widest text-muted py-1">Done</button>
        </div>
      ) : (
        <button onClick={() => setMobileSearch(true)} className="w-full flex items-center gap-3 bg-dark rounded-2xl border border-dark-lighter px-4 h-11 text-left min-w-0">
          <Search className="w-4 h-4 text-muted flex-shrink-0" />
          <span className="flex-1 font-headline text-sm text-muted/60 truncate">
            {whatQuery || whereQuery ? [whatQuery, whereQuery].filter(Boolean).join(" · ") : "Search events…"}
          </span>
        </button>
      )}
    </div>
  );

  const disciplineDropdown = (
    <div className="space-y-1">
      {DISCIPLINE_OPTIONS.map((opt) => {
        const checked = typeFilters.includes(opt.value as EventType);
        return (
          <label key={opt.value} className="flex items-center gap-2.5 cursor-pointer group py-1">
            <span className={`w-[17px] h-[17px] rounded-[5px] border flex items-center justify-center flex-shrink-0 transition-colors ${checked ? "bg-primary border-primary" : "border-dark-lighter group-hover:border-primary/50"}`}>
              {checked && <Check className="w-3 h-3 text-dark" strokeWidth={3} />}
            </span>
            <input type="checkbox" className="sr-only" checked={checked}
              onChange={() => toggleInArray(typeFilters, opt.value as EventType, setTypeFilters)} />
            <span className="font-headline text-xs font-medium uppercase tracking-widest text-light">{opt.label}</span>
          </label>
        );
      })}
    </div>
  );

  const locationDropdown = (
    <div className="flex flex-wrap gap-2">
      {STATE_CHIP_OPTIONS.map((opt) => (
        <button key={opt.value} onClick={() => toggleInArray(stateFilters, opt.value as AustralianState, setStateFilters)}
          className={pillClass(stateFilters.includes(opt.value as AustralianState))}
        >{opt.label}</button>
      ))}
    </div>
  );

  const dateDropdown = (
    <div className="flex flex-col gap-2">
      {DATE_CHIP_OPTIONS.map((opt) => (
        <button key={opt.value} onClick={() => setDateFilter(opt.value as FilterState["dateRange"])}
          className={`${pillClass(dateFilter === opt.value)} text-left`}
        >{opt.label}</button>
      ))}
    </div>
  );

  const [priceMin, priceMax] = priceRange ?? [PRICE_RANGE_MIN, PRICE_RANGE_MAX];

  const onTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const val = Math.round(frac * PRICE_RANGE_MAX);
    const [lo, hi] = priceRange ?? [PRICE_RANGE_MIN, PRICE_RANGE_MAX];
    if (Math.abs(val - lo) <= Math.abs(val - hi)) {
      setPriceRange([Math.min(val, hi - 5), hi]);
    } else {
      setPriceRange([lo, Math.max(val, lo + 5)]);
    }
  };

  const priceDropdown = (
    <div>
      <div className="flex items-center justify-between mb-4">
        <span className="font-headline text-sm font-bold text-light">
          ${priceMin} – ${priceMax}{priceMax === PRICE_RANGE_MAX ? "+" : ""}
        </span>
        {priceRange && (
          <button onClick={() => setPriceRange(null)} className="font-headline text-[10px] font-bold uppercase tracking-widest text-primary hover:text-primary/70">Reset</button>
        )}
      </div>
      <div className="relative h-4 mt-2 mb-1 cursor-pointer" onClick={onTrackClick}>
        <div className="absolute top-1/2 -translate-y-1/2 w-full h-1 rounded-full bg-dark-lighter" />
        <div className="absolute top-1/2 -translate-y-1/2 h-1 rounded-full bg-primary"
          style={{ left: `${(priceMin / PRICE_RANGE_MAX) * 100}%`, right: `${100 - (priceMax / PRICE_RANGE_MAX) * 100}%` }}
        />
        <input type="range" min={PRICE_RANGE_MIN} max={PRICE_RANGE_MAX} value={priceMin}
          onChange={(e) => setPriceRange([Math.min(Number(e.target.value), priceMax - 5), priceMax])}
          className={RANGE_THUMB_CLASS} />
        <input type="range" min={PRICE_RANGE_MIN} max={PRICE_RANGE_MAX} value={priceMax}
          onChange={(e) => setPriceRange([priceMin, Math.max(Number(e.target.value), priceMin + 5)])}
          className={RANGE_THUMB_CLASS} />
      </div>
      <div className="flex items-center justify-between mt-1">
        <span className="font-headline text-[10px] text-muted">${PRICE_RANGE_MIN}</span>
        <span className="font-headline text-[10px] text-muted">${PRICE_RANGE_MAX}+</span>
      </div>
    </div>
  );

  const formatLevelDropdown = (
    <div className="space-y-4">
      <div>
        <p className="font-headline text-[10px] font-bold uppercase tracking-widest text-muted mb-2">Format</p>
        <div className="flex flex-wrap gap-2">
          {FORMAT_CHIP_OPTIONS.map((opt) => (
            <button key={opt.value} onClick={() => toggleInArray(formatFilters, opt.value as CompetitionFormat, setFormatFilters)}
              className={pillClass(formatFilters.includes(opt.value as CompetitionFormat))}
            >{opt.label}</button>
          ))}
        </div>
      </div>
      <div>
        <p className="font-headline text-[10px] font-bold uppercase tracking-widest text-muted mb-2">Level</p>
        <div className="flex flex-wrap gap-2">
          {LEVEL_OPTIONS.map((opt) => (
            <button key={opt.value} onClick={() => toggleInArray(levelFilters, opt.value, setLevelFilters)}
              className={pillClass(levelFilters.includes(opt.value))}
            >{opt.label}</button>
          ))}
        </div>
      </div>
    </div>
  );

  const sortDropdown = (
    <div className="flex flex-col gap-2">
      {SORT_OPTIONS.map((opt) => (
        <button key={opt.value} onClick={() => { setSortBy(opt.value); setOpenDropdown(null); }}
          className={`${pillClass(sortBy === opt.value)} text-left`}
        >{opt.label}</button>
      ))}
    </div>
  );

  const sortLabel = SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? "Sort";
  const shortSortLabel = sortLabel.includes(": ") ? sortLabel.split(": ")[1] : sortLabel;

  const mobileFilterBar = (
    <div className="lg:hidden border-b border-dark-lighter px-3 py-2 flex items-center gap-2">
      <div className="flex flex-1 items-center gap-2 overflow-x-auto no-scrollbar min-w-0">
      <FilterTrigger label={shortSortLabel} active={sortBy !== "date"}
        isOpen={openDropdown === "sort-mobile"}
        onToggle={() => setOpenDropdown(openDropdown === "sort-mobile" ? null : "sort-mobile")}
        panelClassName="w-48" icon={<ArrowUpDown className="w-3.5 h-3.5" />}
      >
        {sortDropdown}
      </FilterTrigger>

      <button onClick={() => { setOpenDropdown(null); setFilterSheet(true); }} data-testid="mobile-filters-open"
        className={`flex-shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-full font-headline text-xs font-bold uppercase tracking-widest border transition-colors ${activeChips.length > 0 ? "border-primary/35 bg-primary/[0.08] text-primary" : "border-transparent text-muted"}`}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
        Filters
        {activeChips.length > 0 && (
          <span className="ml-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-dark text-[10px] font-black flex items-center justify-center">
            {activeChips.length}
          </span>
        )}
      </button>
      </div>

      {mobileViewToggle}
    </div>
  );

  const filterSubNav = (
    <div ref={subNavRef} className="flex-shrink-0">
      {mobileFilterBar}
      <div className="hidden lg:flex border-b border-dark-lighter bg-dark-darker px-3 lg:px-6 py-2 items-center gap-2">
      <div className="flex flex-1 items-center gap-1 overflow-x-auto min-w-0">
      <FilterTrigger label={sortLabel} active={sortBy !== "date"}
        isOpen={openDropdown === "sort"} onToggle={() => setOpenDropdown(openDropdown === "sort" ? null : "sort")}
        panelClassName="w-48" icon={<ArrowUpDown className="w-3.5 h-3.5" />}
      >
        {sortDropdown}
      </FilterTrigger>
      <FilterTrigger label="Discipline" active={typeFilters.length > 0} isOpen={openDropdown === "discipline"}
        onToggle={() => setOpenDropdown(openDropdown === "discipline" ? null : "discipline")}>
        {disciplineDropdown}
      </FilterTrigger>
      <FilterTrigger label="Location" active={stateFilters.length > 0} isOpen={openDropdown === "location"}
        onToggle={() => setOpenDropdown(openDropdown === "location" ? null : "location")} panelClassName="w-56">
        {locationDropdown}
      </FilterTrigger>
      <FilterTrigger label="Date" active={dateFilter !== "all"} isOpen={openDropdown === "date"}
        onToggle={() => setOpenDropdown(openDropdown === "date" ? null : "date")} panelClassName="w-48">
        {dateDropdown}
      </FilterTrigger>
      <FilterTrigger label="Price" active={!!priceRange} isOpen={openDropdown === "price"}
        onToggle={() => {
          if (openDropdown === "price") setOpenDropdown(null);
          else if (priceRange) setPriceRange(null);
          else setOpenDropdown("price");
        }} panelClassName="w-64">
        {priceDropdown}
      </FilterTrigger>
      <FilterTrigger label="Format & Level" active={formatFilters.length > 0 || levelFilters.length > 0} isOpen={openDropdown === "format-level"}
        onToggle={() => setOpenDropdown(openDropdown === "format-level" ? null : "format-level")} panelClassName="w-60">
        {formatLevelDropdown}
      </FilterTrigger>
      {hasActiveFilters && (
        <button onClick={clearFilters} className="ml-1 flex-shrink-0 font-headline text-xs font-medium uppercase tracking-widest text-muted hover:text-light transition-colors">Clear All</button>
      )}
      </div>
      {viewToggle}
      </div>
    </div>
  );

  const filterSheetOverlay = filterSheet ? createPortal(
    <div className="lg:hidden fixed inset-0 z-[60] flex flex-col bg-dark-darker" role="dialog" aria-modal="true" aria-label="Filters">
      <div className="flex items-center justify-between px-4 h-14 border-b border-dark-lighter flex-shrink-0">
        <span className="font-headline text-sm font-black uppercase tracking-widest text-light">Filters</span>
        <button onClick={() => setFilterSheet(false)} aria-label="Close filters"
          className="w-10 h-10 -mr-2 flex items-center justify-center text-muted hover:text-light transition-colors">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-5 space-y-7">
        <SheetSection title="Discipline">{disciplineDropdown}</SheetSection>
        <SheetSection title="Location">{locationDropdown}</SheetSection>
        <SheetSection title="Date">{dateDropdown}</SheetSection>
        <SheetSection title="Price">{priceDropdown}</SheetSection>
        <SheetSection title="Format & Level">{formatLevelDropdown}</SheetSection>
      </div>

      <div className="flex-shrink-0 border-t border-dark-lighter px-4 py-3 flex items-center gap-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button onClick={clearFilters} disabled={activeChips.length === 0}
          className="font-headline text-xs font-bold uppercase tracking-widest text-muted hover:text-light transition-colors disabled:opacity-40">
          Clear all
        </button>
        <button onClick={() => setFilterSheet(false)}
          className="flex-1 bg-machined text-dark font-headline text-xs font-bold uppercase tracking-widest h-11 rounded-xl">
          Show {total} event{total !== 1 ? "s" : ""}
        </button>
      </div>
    </div>,
    document.body,
  ) : null;

  const resultsHeader = (
    <div className="px-3 lg:px-6 pt-4 pb-1 flex items-center justify-between gap-3 flex-wrap flex-shrink-0">
      <h2 className="font-headline text-base lg:text-xl font-black italic tracking-tighter text-light">
        {whereChoices ? (
          <>Choose a location to continue</>
        ) : searchOrigin ? (
          <>
            <span className="text-primary">{total}</span> closest event{total !== 1 ? "s" : ""} to{" "}
            <span className="text-light">{whereQuery || "your location"}</span>
          </>
        ) : (
          <>
            <span className="text-primary">{total}</span> event{total !== 1 ? "s" : ""} found
          </>
        )}
      </h2>
    </div>
  );

  const activeChipsRow = activeChips.length > 0 ? (
    <div className="px-3 lg:px-6 pb-3 pt-2 flex flex-wrap gap-2 flex-shrink-0">
      {activeChips.map((chip) => (
        <button key={chip.key} onClick={chip.onRemove}
          className="inline-flex items-center gap-1.5 pl-3 pr-2 py-1.5 rounded-full bg-primary/10 border border-primary/30 text-primary font-headline text-[11px] font-bold uppercase tracking-widest hover:bg-primary/20 transition-colors"
        >
          {chip.label} <X className="w-3 h-3" />
        </button>
      ))}
      <button onClick={clearFilters} data-testid="mobile-clear-filters"
        className="lg:hidden px-2 py-1.5 font-headline text-[11px] font-bold uppercase tracking-widest text-muted hover:text-light transition-colors">
        Clear all
      </button>
    </div>
  ) : null;

  const otherEventsBlock = () => (
    otherEvents.length > 0 ? (
      <div className="mt-8 pt-6 border-t border-dark-lighter">
        <p className="font-headline text-[10px] font-black uppercase tracking-widest text-muted-dark mb-3">
          Other events you may like
        </p>
        <div data-testid="other-events" className={CARD_LIST}>
          {otherEvents.map((event) => (
            <EventCard key={event.id} event={event} className="w-full" />
          ))}
        </div>
      </div>
    ) : null
  );

  const loadMoreControl = hasMore ? (
    <div className="flex justify-center py-5">
      <button
        type="button"
        onClick={loadMore}
        disabled={loadingMore}
        data-testid="load-more-events"
        className="inline-flex items-center gap-2 font-headline text-xs font-bold uppercase tracking-widest border border-dark-lighter text-light hover:border-primary hover:text-primary px-5 py-2.5 rounded-full transition-colors disabled:opacity-60"
      >
        {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        {loadingMore ? "Loading" : "Load more events"}
      </button>
    </div>
  ) : null;

  const noResults = (size: "lg" | "sm") => (
    <div>
      <div className={size === "lg" ? "p-10 text-center" : "px-4 py-8 text-center"}>
        <p className={`font-headline font-black italic tracking-tighter text-light mb-2 ${size === "lg" ? "text-2xl" : "text-lg"}`}>
          No events matched your search.
        </p>
        <p className="font-headline text-[13px] text-muted mb-4">
          Nothing here fits every filter you have set. Try removing one, or take a look at these.
        </p>
        <button onClick={clearFilters}
          className={`font-headline font-medium uppercase tracking-widest border border-primary text-primary hover:bg-primary hover:text-dark transition-colors rounded-full ${size === "lg" ? "text-sm px-5 py-2.5" : "text-xs px-4 py-2"}`}
        >Clear Filters</button>
      </div>

      {suggestions.length > 0 && (
        <div>
          <p className="font-headline text-[10px] font-black uppercase tracking-widest text-muted-dark mb-3">
            All events
          </p>
          <div data-testid="suggested-events" className={CARD_LIST}>
            {suggestions.map((event) => (
              <EventCard key={event.id} event={event} className="w-full" />
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const whereChoicePending = (size: "lg" | "sm") => (
    <div data-testid="where-choice-pending" className={size === "lg" ? "p-10 text-center" : "px-4 py-8 text-center"}>
      <p className="font-headline text-[13px] text-muted">
        Choose the state above, then the closest events will appear.
      </p>
    </div>
  );

  const emptyState = whereChoices ? whereChoicePending("lg") : noResults("lg");

  const loadingState = (
    <div className="flex items-center justify-center gap-2 py-10 font-headline text-xs uppercase tracking-widest text-muted">
      <Loader2 className="w-4 h-4 animate-spin" />
      Loading events
    </div>
  );

  const detailSkeleton = (
    <div className="p-6 animate-pulse">
      <div className="w-full h-[220px] rounded-2xl bg-dark" />
      <div className="mt-6 h-6 w-2/3 rounded bg-dark" />
      <div className="mt-3 h-4 w-1/3 rounded bg-dark" />
      <div className="mt-6 space-y-2">
        <div className="h-4 w-full rounded bg-dark" />
        <div className="h-4 w-11/12 rounded bg-dark" />
        <div className="h-4 w-9/12 rounded bg-dark" />
      </div>
    </div>
  );

  const gridContent = (
    <div className={view === "list" ? "flex-1 overflow-y-auto px-3 py-4" : "hidden"}>
      <div className={`${CARD_COLUMN_WIDTH} mx-auto`}>
        {displayEvents.length === 0 ? (
          whereChoices ? emptyState : eventsLoading ? loadingState : emptyState
        ) : (
          <>
            <div className={CARD_LIST}>
              {displayEvents.map((event) => (
                <EventCard key={event.id} event={event} className="w-full" />
              ))}
            </div>
            {loadMoreControl}
            {otherEventsBlock()}
          </>
        )}
      </div>
    </div>
  );

  const splitContent = (
    <div className={view === "list" ? "flex flex-1 min-h-0" : "hidden"}>
      <div className="w-[372px] flex-shrink-0 border-r border-dark-lighter overflow-y-auto px-4 py-4">
        {displayEvents.length === 0 ? (
          whereChoices ? whereChoicePending("sm") : eventsLoading ? loadingState : noResults("sm")
        ) : (
          <>
            <div className={CARD_LIST}>
              {displayEvents.map((event) => (
                <EventCard
                  key={event.id}
                  event={event}
                  className="w-full"
                  selected={activeId === event.id}
                  onSelect={() => handleListSelect(event.id)}
                />
              ))}
            </div>
            {loadMoreControl}
            {otherEventsBlock()}
          </>
        )}
      </div>

      <div key={activeId ?? "none"} className="flex-1 min-w-0 overflow-y-auto">
        {displayEvents.length === 0 ? null
          : detailError ? (
            <div className="p-10 text-center">
              <p className="font-headline text-sm font-bold uppercase tracking-widest text-muted mb-4">
                That event could not be loaded.
              </p>
              {activeId && (
                <Link href={`/events/${activeId}`}
                  className="inline-flex items-center gap-2 font-headline text-xs font-bold uppercase tracking-widest border border-dark-lighter text-light hover:border-primary hover:text-primary px-4 py-2 rounded-full transition-colors">
                  Open the event page
                </Link>
              )}
            </div>
          )
          : detail && detail.event.id === activeId ? <EventDetailView data={detail} variant="panel" />
          : detailSkeleton}
      </div>
    </div>
  );

  const mapContent = (
    <div className={view === "map" ? "flex flex-col lg:flex-row flex-1 min-h-0" : "hidden"}>
      <div ref={listRef} className="hidden lg:flex flex-col lg:w-[372px] lg:flex-shrink-0 border-b lg:border-b-0 lg:border-r border-dark-lighter bg-dark-darker overflow-y-auto lg:max-h-none px-4 py-3 lg:py-4">
        {displayEvents.length === 0 ? (
          whereChoices ? whereChoicePending("sm") : eventsLoading ? loadingState : noResults("sm")
        ) : (
          <>
            <div className={CARD_LIST}>
              {displayEvents.map((event) => (
                <EventCard key={event.id} event={event} className="w-full" selected={selectedId === event.id} onSelect={() => handleSelect(event.id)} />
              ))}
            </div>
            {loadMoreControl}
            {otherEventsBlock()}
          </>
        )}
      </div>
      <div className="flex-1 relative min-h-[260px] lg:min-h-[320px]">
        {mapEverViewed && (
          <EventMap
            events={displayEvents}
            selectedId={selectedId}
            onMarkerClick={handleSelect}
            initialCenter={initialCenter}
            ref={mapRef}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="app-shell flex flex-col">
      {desktopHeader}
      {mobileHeader}
      {filterSubNav}
      {locationError && (
        <div role="alert" data-testid="location-error" className="px-3 lg:px-6 pt-3">
          <p className="rounded-md border border-red-500/30 bg-red-900/20 px-4 py-2.5 font-headline text-[12px] leading-relaxed text-red-400">
            {locationError}
          </p>
        </div>
      )}
      {whereChoices && (
        <div role="group" aria-label="Choose a location" data-testid="where-choices"
          className="px-3 lg:px-6 pt-3">
          <div className="rounded-xl border border-primary/30 bg-dark px-4 py-3">
            <p className="font-headline text-[11px] font-black uppercase tracking-widest text-primary">
              Several places match “{whereQuery.trim()}” · choose one
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {whereChoices.map((choice) => (
                <button key={choice.label} type="button"
                  onClick={() => chooseWhere(choice)}
                  className="rounded-lg border border-dark-lighter bg-dark-darker px-3 py-2 text-left font-headline text-[12px] text-light transition-colors hover:border-primary/50 hover:text-primary">
                  <span className="block">{choice.label}</span>
                  <span className="block text-[10px] uppercase tracking-widest text-muted">
                    {choice.stateName || choice.stateCode.toUpperCase()}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {resultsHeader}
      {activeChipsRow}

      <div className="flex-1 min-h-0 flex flex-col">
        {splitView ? splitContent : gridContent}
        {mapContent}
      </div>

      {filterSheetOverlay}
    </div>
  );
}

export default function EventsListing() {
  return <Suspense><EventsListingInner /></Suspense>;
}
