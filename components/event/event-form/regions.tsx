"use client";

import { MIN_TEAM_SIZE, MAX_TEAM_SIZE, ticketFormatLabel } from "@/lib/team-tickets";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, startTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import Image from "next/image";
import {
  ArrowRight, Calendar, Check, ChevronDown, ChevronUp, ExternalLink, EyeOff, FileText,
  MapPin, Move, Pencil, Plus, Ticket, Trash2, Upload, X,
} from "lucide-react";
import { collapsePanel, keepInView, popIn, revealPanel, settleIn } from "./motion";
import { InfoTip } from "./info-tip";
import { Button } from "@/components/ui/button";
import AddressAutocomplete from "@/components/ui/AddressAutocomplete";
import SuburbAutocomplete  from "@/components/ui/SuburbAutocomplete";
import LocationPreviewMap  from "@/components/organiser/LocationPreviewMap";
import DatePicker          from "@/components/ui/DatePicker";
import SelectMenu          from "@/components/ui/SelectMenu";
import TimePicker          from "@/components/ui/TimePicker";
import {
  BANNER_META_CLASS, BANNER_TITLE_CLASS, DISCIPLINE_PILL_CLASS,
  DetailLabel, DetailSub, DetailValue, PrizePoolCard, RequiredMark, SectionHeading, SidebarCard,
} from "@/components/event/EventDetailView";
import { formatDivisionLabel } from "@/lib/divisions";
import { isFreeEvent } from "@/lib/event-types";
import { locationFieldErrors } from "@/lib/event-location";
import { ticketFeeBreakdown } from "@/lib/platform-fee";
import { normalisePrizeAmount } from "@/lib/prize-pool";
import { ACL_REFUND_NOTE, REFUND_PRESETS, describeTiers, matchRefundPreset } from "@/lib/refund-policy";
import { UPLOAD_LIMITS, TYPE_MIMES, MAX_GALLERY_PHOTOS } from "@/lib/upload-limits";
import { CENTRED, useDragPosition } from "@/hooks/useDragPosition";
import {
  formatDiscipline, formatEventDate, formatEventDateRange, formatLevel,
} from "@/lib/utils";
import { STATE_LABELS } from "@/types";
import OrganiserContactDetails from "@/components/OrganiserContactDetails";
import { useSettings } from "@/context/SettingsContext";
import {
  CONTACT_FIELDS, NO_CONTACT_OVERRIDE, effectiveVisibility, hasContact,
  type ContactField, type ContactVisibility, type OrganiserContact,
} from "@/lib/organiser-contact";
import {
  DISCIPLINES, DISCIPLINE_CATS, EMPTY_WAVE, INTENSITY_LEVELS, RichTextEditor, fmt24to12, inputCls, waveQty,
  waveTeamSize, eventCap,
  type AusState, type Discipline, type FormState, type OrganisationRefund, type RegionId, type Wave,
} from "./shared";

/* Every control takes the whole form and a patch function, like the steps did. */
type Update = (patch: Partial<FormState>) => void;
interface Props { form: FormState; update: Update }

export const MAX_INFO_PDFS = 10;
// Same caps the upload routes enforce. Checking at pick time matters because
// uploads are deferred to save: without this an oversized file is accepted
// silently and only fails when the organiser publishes (issue #300).
const MAX_PDF_BYTES   = UPLOAD_LIMITS.document.bytes;
const MAX_COVER_BYTES = UPLOAD_LIMITS.cover.bytes;
const MAX_PHOTO_BYTES = UPLOAD_LIMITS.photo.bytes;
const formatMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const oversizedMessage = (rejected: File[], maxBytes: number, kind: string) => {
  const first = rejected[0];
  const others = rejected.length > 1 ? ` (and ${rejected.length - 1} more)` : "";
  return `"${first.name}" is ${formatMb(first.size)}${others}. ${kind} must be ${formatMb(maxBytes)} or smaller.`;
};

/**
 * A text box that sits where its text will appear on the page, so the
 * organiser can see at a glance where to type: a translucent fill with a
 * full border, in the same size and style as the text it becomes.
 */
const ghostInput =
  "bg-dark/60 backdrop-blur-sm border border-light/20 rounded-md px-3 py-1.5 hover:border-light/40 focus:border-primary focus:outline-none placeholder:text-placeholder transition-colors";

const chip = (on: boolean) =>
  `font-headline text-[11px] font-bold uppercase tracking-widest px-3 py-2 rounded-md border transition-colors ${
    on ? "border-primary bg-primary/10 text-primary" : "border-dark-lighter text-light hover:border-primary/40"
  }`;

const optionCard = (on: boolean) =>
  `flex flex-col items-start text-left gap-0.5 px-3 py-2.5 rounded-md border transition-colors ${
    on ? "border-primary bg-primary/10" : "border-dark-lighter hover:border-primary/40"
  }`;

/* ── Region chrome ─────────────────────────────────────────── */

/** The one line under a field that still needs filling in. Quiet on purpose. */
export function MissingHint({ message }: { message: string }) {
  return (
    <p className="mt-2 flex items-start gap-2 font-headline text-[10px] font-bold uppercase tracking-widest leading-snug text-orange-300/90">
      <span className="w-1.5 h-1.5 mt-[3px] rounded-full bg-orange-400 shrink-0" aria-hidden="true" /> {message}
    </p>
  );
}

/**
 * One part of the page the organiser fills in. Its id is what the checklist
 * scrolls to. It draws nothing itself: an unfinished field shows it on its own
 * border or label, so the page never fills up with boxes.
 */
export function Region({ id, missing, children, className = "" }: {
  id: RegionId; missing?: string; children: ReactNode; className?: string;
}) {
  return (
    <div id={`region-${id}`} data-region={id} data-missing={missing ? "true" : undefined} className={`scroll-mt-48 ${className}`}>
      {children}
    </div>
  );
}

/** A row of the Event Details card: the public value, and its editor in place. */
export function EditableDetail({ id, label, value, placeholder, open, onToggle, onNext, nextLabel, missing, required = true, children }: {
  id: RegionId; label: string; value: ReactNode | null; placeholder: string; required?: boolean;
  open: boolean; onToggle: () => void; missing?: string; children: ReactNode;
  /** Move on from this row: the next unfinished one, or close when there is none. */
  onNext: () => void;
  nextLabel: string | null;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const hasValue = value != null;
  const hadValue = useRef(hasValue);
  // The panel stays mounted while it folds away, so closing animates like
  // opening does. Adjusted during render, so the closing frame never drops it.
  const [wasOpen, setWasOpen] = useState(open);
  const [closing, setClosing] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    setClosing(!open);
  }
  useLayoutEffect(() => {
    if (!closing) return;
    return collapsePanel(panelRef.current, () => setClosing(false));
  }, [closing]);
  useEffect(() => {
    if (!open) return;
    // Measure before the panel collapses for its opening animation: React has
    // just rendered it at full height, so this is where the row will end.
    keepInView(rowRef.current);
    revealPanel(panelRef.current);
  }, [open]);
  // A row filled in for the first time lets its value settle in, so the
  // organiser sees where what they chose landed on the page.
  useEffect(() => {
    if (hasValue && !hadValue.current) settleIn(valueRef.current);
    hadValue.current = hasValue;
  }, [hasValue]);

  return (
    <Region id={id} missing={open ? undefined : missing}>
      <div ref={rowRef} className={`-mx-3 px-3 py-2 rounded-lg transition-colors ${open ? "bg-dark-light" : "hover:bg-white/[0.03]"}`}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={`${open ? "Done editing" : "Edit"} ${id}`}
          className="w-full flex items-start justify-between gap-3 text-left group"
        >
          <div className="min-w-0">
            <DetailLabel>
              <span className={missing && !open ? "text-orange-300" : undefined}>{label}</span>
              {required && <RequiredMark />}
            </DetailLabel>
            <div ref={valueRef}>
              {value ?? (
                <p className={`font-headline text-sm italic ${missing && !open ? "text-orange-300/80" : "text-placeholder"}`}>{placeholder}</p>
              )}
            </div>
          </div>
          <span className="mt-1 shrink-0 inline-flex items-center gap-1 font-headline text-[10px] font-bold uppercase tracking-widest text-muted group-hover:text-primary transition-colors">
            {open ? <><Check className="w-3 h-3" /> Done</> : <><Pencil className="w-3 h-3" /> {value ? "Edit" : "Add"}</>}
          </span>
        </button>
        {(open || closing) && (
          <div ref={panelRef} className="pt-4 pb-1 space-y-4"
            // Folding away: out of reach, so nothing in it can be clicked or focused.
            inert={!open || undefined} aria-hidden={!open || undefined}>
            {children}
            <div className="flex justify-end pt-1">
              <button type="button" onClick={onNext}
                className="inline-flex items-center gap-1.5 rounded-full border border-dark-lighter px-3 py-1.5 font-headline text-[10px] font-bold uppercase tracking-widest text-light hover:border-primary/50 hover:text-primary transition-colors">
                {nextLabel ? <>Next: {nextLabel} <ArrowRight className="w-3 h-3" /></> : <><Check className="w-3 h-3" /> Done</>}
              </button>
            </div>
          </div>
        )}
      </div>
    </Region>
  );
}

/** A labelled field in a details row. `hint` is a short tag on the right ("Optional"); `info` is guidance in a bubble. */
function MiniField({ label, hint, info, error, children }: { label: string; hint?: string; info?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="flex items-center gap-1.5 font-headline text-[10px] font-bold uppercase tracking-widest text-light">
          {label}
          {info && <InfoTip label={label}>{info}</InfoTip>}
        </span>
        {hint && <span className="font-headline text-[10px] uppercase tracking-widest text-muted">{hint}</span>}
      </div>
      {children}
      {error && <p role="alert" className="font-headline text-[10px] uppercase tracking-widest text-red-400 mt-1.5">{error}</p>}
    </div>
  );
}

/* ── Banner ────────────────────────────────────────────────── */

export function CoverMedia({ src, position }: { src: string | null; position?: string }) {
  return src
    ? <Image src={src} alt="Cover preview" fill unoptimized={src.startsWith("blob:")} sizes="100vw" className="object-cover"
        style={{ objectPosition: position || CENTRED }} />
    : <div className="absolute inset-0 placeholder-stripes scan-grid" />;
}

/**
 * The banner itself is the cover upload: click anywhere above the title. With
 * a cover in place the controls move to the corner, out of the photo's way.
 *
 * Reposition lays a drag surface over the whole banner, title included, so the
 * organiser chooses which part of the photo the banner and the cards keep
 * (issue #586). It is the same frame the public page crops to, so what they
 * see while dragging is what athletes get.
 */
export function CoverControls({ form, update, missing }: Props & { missing?: string }) {
  const [error, setError] = useState("");
  const [reposition, setReposition] = useState(false);
  const hasCover = !!(form.coverImage || form.coverImageUrl);
  const active = reposition && hasCover;
  const { frameRef, handlers } = useDragPosition({
    enabled: active,
    position: form.coverPosition,
    onChange: coverPosition => update({ coverPosition }),
  });

  const pick = (file: File | null) => {
    if (file && file.size > MAX_COVER_BYTES) {
      setError(oversizedMessage([file], MAX_COVER_BYTES, "Images"));
      return;
    }
    setError("");
    setReposition(false);
    // A new photo has its own composition: start it centred.
    update({ coverImage: file, coverPosition: CENTRED });
  };
  const input = (
    <input type="file" accept={TYPE_MIMES.cover.join(",")} className="sr-only" aria-label="Cover image"
      onChange={e => { pick(e.target.files?.[0] ?? null); e.target.value = ""; }} />
  );

  return (
    <div id="region-cover" data-region="cover" data-missing={missing ? "true" : undefined} className="absolute inset-0">
      {active && (
        <div
          ref={frameRef}
          {...handlers}
          role="application"
          tabIndex={0}
          aria-label="Cover position. Drag, or use the arrow keys, to choose which part of the photo shows."
          data-testid="cover-reposition-surface"
          className="absolute inset-0 z-20 cursor-grab active:cursor-grabbing touch-none select-none bg-black/20 flex items-center justify-center focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2"
        >
          <span className="pointer-events-none flex items-center gap-1.5 rounded-lg bg-black/60 px-3 py-2 font-headline text-[11px] font-bold uppercase tracking-wider text-white">
            <Move className="w-3.5 h-3.5" /> Drag to reposition
          </span>
        </div>
      )}
      {hasCover ? (
        <div className="absolute top-3 right-3 sm:top-4 sm:right-4 z-30 flex items-center gap-2">
          {active ? (
            <button type="button" onClick={() => setReposition(false)}
              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-2 font-headline text-[10px] font-bold uppercase tracking-widest text-dark hover:opacity-90 transition-opacity">
              <Check className="w-3.5 h-3.5" /> Done
            </button>
          ) : (
            <>
              <button type="button" onClick={() => setReposition(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-dark/80 backdrop-blur px-3.5 py-2 font-headline text-[10px] font-bold uppercase tracking-widest text-light hover:text-primary transition-colors">
                <Move className="w-3.5 h-3.5" /> Reposition
              </button>
              <label className="cursor-pointer inline-flex items-center gap-1.5 rounded-full bg-dark/80 backdrop-blur px-3.5 py-2 font-headline text-[10px] font-bold uppercase tracking-widest text-light hover:text-primary transition-colors">
                <Upload className="w-3.5 h-3.5" /> Change cover
                {input}
              </label>
              <button type="button" onClick={() => update({ coverImage: null, coverImageUrl: "", coverPosition: CENTRED })} aria-label="Remove cover image"
                className="w-8 h-8 rounded-full bg-dark/80 backdrop-blur text-light hover:text-primary flex items-center justify-center transition-colors">
                <X className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      ) : (
        <label className="absolute inset-0 cursor-pointer group flex items-start justify-center pt-5 sm:pt-6">
          <span className={`flex flex-col items-center gap-1.5 rounded-xl border-2 border-dashed px-5 py-3.5 sm:px-6 sm:py-5 bg-dark/60 backdrop-blur-sm transition-colors ${
            missing ? "border-orange-400/70" : "border-light/25 group-hover:border-primary/60"
          }`}>
            <Upload className="w-6 h-6 text-primary" />
            <span className="font-headline text-[11px] font-bold uppercase tracking-widest text-light">Upload cover image<RequiredMark /></span>
            <span className="font-headline text-[10px] uppercase tracking-widest text-muted">JPG · PNG · WEBP · 1920×1080</span>
          </span>
          {input}
        </label>
      )}
      {error && (
        <p className="absolute top-3 left-3 right-3 sm:right-auto z-10 rounded-md bg-dark/90 px-3 py-2 font-headline text-[10px] uppercase tracking-widest text-red-400">{error}</p>
      )}
    </div>
  );
}

/**
 * The category pill (stored as `discipline`). Organisers see it called
 * "Category". It opens a dropdown listbox under the pill (#579). The banner
 * clips anything that overflows it, so the list is portalled to <body> and
 * placed with fixed positioning against the pill.
 */
export function DisciplinePill({ form, update, missing }: Props & { missing?: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = "discipline-listbox";

  const place = useCallback(() => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = 288;
    const left = Math.min(Math.max(r.left, 16), window.innerWidth - width - 16);
    const up = window.innerHeight - r.bottom < 300 && r.top > 300;
    setPos({ left, top: up ? r.top - 6 : r.bottom + 6, up });
  }, []);

  const openMenu = () => {
    const i = DISCIPLINES.findIndex(d => d.v === form.discipline);
    setActive(i >= 0 ? i : 0);
    place();
    setOpen(true);
  };
  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const choose = (v: Discipline) => {
    if (v !== form.discipline) update({ discipline: v, categories: [] });
    setOpen(false);
    // Next on the banner is the name, so the cursor goes there.
    const title = document.querySelector<HTMLTextAreaElement>("#region-title textarea");
    if (title && !title.value.trim()) requestAnimationFrame(() => title.focus());
    else buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    popIn(listRef.current, 0.97);
    listRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!buttonRef.current?.contains(t) && !listRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, place]);

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(true); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(a => (a + 1) % DISCIPLINES.length); }
    if (e.key === "ArrowUp")   { e.preventDefault(); setActive(a => (a - 1 + DISCIPLINES.length) % DISCIPLINES.length); }
    if (e.key === "Home")      { e.preventDefault(); setActive(0); }
    if (e.key === "End")       { e.preventDefault(); setActive(DISCIPLINES.length - 1); }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(DISCIPLINES[active].v); }
  };

  return (
    <span id="region-discipline" data-region="discipline" data-missing={missing ? "true" : undefined} className="inline-block scroll-mt-48">
      <button ref={buttonRef} type="button" onClick={() => (open ? close() : openMenu())}
        onKeyDown={e => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); openMenu(); } }}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label="Choose category"
        className={form.discipline
          ? `${DISCIPLINE_PILL_CLASS} inline-flex items-center gap-1.5 hover:brightness-110`
          : `inline-flex items-center gap-1.5 font-headline text-[11px] font-bold uppercase tracking-widest px-3.5 py-1.5 rounded-full border-2 border-dashed shadow-lg ${
              missing ? "border-orange-400/80 text-orange-300" : "border-primary text-primary"
            } bg-darker/90 backdrop-blur-sm hover:bg-primary/15 transition-colors`}>
        {form.discipline ? formatDiscipline(form.discipline) : <><Plus className="w-3.5 h-3.5" /> Category<RequiredMark /></>}
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && pos && typeof document !== "undefined" && createPortal(
        // The wrapper carries the drop-up shift. popIn animates the list's own
        // transform and clears it when done, which would wipe the shift and
        // drop the menu over the button.
        <div style={{ left: pos.left, top: pos.top, transform: pos.up ? "translateY(-100%)" : undefined }}
          className="fixed z-[70]">
        <div ref={listRef} id={listId} role="listbox" aria-label="Category" tabIndex={-1}
          aria-activedescendant={`discipline-option-${DISCIPLINES[active].v}`}
          onKeyDown={onListKey}
          className="w-72 max-w-[calc(100vw-32px)] rounded-lg border border-dark-lighter bg-dark-light p-1.5 shadow-2xl focus:outline-none">
          {DISCIPLINES.map((d, i) => {
            const on = form.discipline === d.v;
            return (
              <div key={d.v} id={`discipline-option-${d.v}`} role="option" aria-selected={on}
                data-active={i === active ? "true" : undefined}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(d.v)}
                className={`flex items-start justify-between gap-3 px-3 py-2.5 rounded-md cursor-pointer transition-colors ${
                  i === active ? "bg-white/[0.06]" : ""
                }`}>
                <div className="min-w-0">
                  <div className={`font-headline text-[13px] font-bold uppercase tracking-widest ${on ? "text-primary" : "text-light"}`}>{d.l}</div>
                  <div className="font-headline text-[10px] uppercase tracking-widest text-muted mt-0.5">{d.d}</div>
                </div>
                {on && <Check className="w-4 h-4 text-primary shrink-0 mt-0.5" />}
              </div>
            );
          })}
        </div>
        </div>,
        document.body,
      )}
    </span>
  );
}

/** The h1, typed straight into. A textarea so a long name wraps as the title does. */
export function TitleInput({ form, update, missing }: Props & { missing?: string }) {
  // Grows with the text where the browser has no field-sizing (Firefox, Safari).
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [form.title]);

  return (
    // The size sits on the wrapper too: globals.css lifts phone inputs to
    // max(16px, 1em) against iOS zoom, and 1em is the parent's size.
    <div id="region-title" data-region="title" data-missing={missing ? "true" : undefined} className="scroll-mt-48 mb-4 sm:mb-3 text-[28px] sm:text-4xl lg:text-5xl">
      {/* The box is drawn here rather than on the textarea, so slanting the
          text below does not slant its border too. */}
      <div onClick={() => ref.current?.focus()}
        className={`bg-dark/60 backdrop-blur-sm border rounded-md px-3 py-1.5 transition-colors cursor-text ${
          missing ? "border-orange-400" : "border-light/20 hover:border-light/40 focus-within:border-primary"
        }`}>
        <textarea
          ref={ref}
          rows={1}
          maxLength={80}
          value={form.title}
          onChange={e => update({ title: e.target.value.replace(/\n/g, " ") })}
          onKeyDown={e => {
            if (e.key !== "Enter") return;
            // Enter finishes the name and moves on to the description below it.
            e.preventDefault();
            const next = document.querySelector<HTMLElement>("#region-description [contenteditable]");
            next?.scrollIntoView({ behavior: "smooth", block: "center" });
            next?.focus({ preventScroll: true });
          }}
          placeholder="e.g. Apex Throwdown Sydney 2026"
          aria-label="Event title"
          // The title is italic on the event page, but a browser always draws the
          // caret upright, so typing into italic text left a straight cursor
          // beside slanted letters (#579). Upright glyphs sheared by the same
          // angle look the same as the italic and lean the caret with them.
          className={`${BANNER_TITLE_CLASS} !not-italic [transform:skewX(-10deg)] !mb-0 block w-full resize-none overflow-hidden [field-sizing:content] bg-transparent placeholder:text-placeholder focus:outline-none`}
        />
      </div>
      <div className="flex items-start justify-between gap-4 mt-2 text-[10px] leading-snug">
        <div className="min-w-0 flex-1 flex [&>p]:mt-0">
          {missing ? <MissingHint message={missing} /> : (
            <span className="font-headline text-[10px] uppercase tracking-widest text-muted">Event title<RequiredMark /></span>
          )}
        </div>
        <span className="shrink-0 font-headline text-[10px] uppercase tracking-widest text-muted mt-px">{form.title.length}/80</span>
      </div>
    </div>
  );
}

/** Location and date under the title, as athletes read them. Each opens its row. */
export function BannerMeta({ form, onOpen }: { form: FormState; onOpen: (id: RegionId) => void }) {
  const place = [form.venue.trim() || form.city.trim(), form.state ? STATE_LABELS[form.state] : ""].filter(Boolean).join(", ");
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => onOpen("location")} className={`${BANNER_META_CLASS} hover:text-primary transition-colors`}>
        <MapPin className="w-3.5 h-3.5 text-primary" />
        {place || <span className="italic text-placeholder normal-case tracking-normal">Add a venue</span>}
      </button>
      <button type="button" onClick={() => onOpen("date")} className={`${BANNER_META_CLASS} hover:text-primary transition-colors`}>
        <Calendar className="w-3.5 h-3.5 text-primary" />
        {form.date ? dateLabel(form) : <span className="italic text-placeholder normal-case tracking-normal">Add a date</span>}
      </button>
    </div>
  );
}

export function dateLabel(form: Pick<FormState, "date" | "endDate">): string {
  return form.endDate && form.endDate !== form.date
    ? formatEventDateRange(form.date, form.endDate)
    : formatEventDate(form.date);
}

/* ── Main column ───────────────────────────────────────────── */

export function DescriptionEditor({ form, update, missing }: Props & { missing?: string }) {
  return (
    <Region id="description" missing={missing}>
      <RichTextEditor value={form.description} onChange={html => update({ description: html })} invalid={!!missing} />
      {missing && <MissingHint message={missing} />}
    </Region>
  );
}

export function PrizePoolEditor({ form, update }: Props) {
  if (!form.prizeMoney) {
    return (
      <div className="relative">
        <button type="button" onClick={() => update({ prizeMoney: true })}
          className="w-full rounded-xl border border-dashed border-dark-lighter hover:border-primary/40 pl-5 pr-12 py-4 flex items-center gap-3 text-left transition-colors group">
          <Plus className="w-4 h-4 text-primary shrink-0" />
          <span className="font-headline text-[12px] font-bold uppercase tracking-widest text-light group-hover:text-primary transition-colors">
            Add a prize pool <span className="text-muted-dark font-medium">· Optional</span>
          </span>
        </button>
        <span className="absolute right-4 top-1/2 -translate-y-1/2 flex">
          <InfoTip label="Prize pool">
            Only add one if the event offers cash prizes. Athletes see the total near the top of the page.
          </InfoTip>
        </span>
      </div>
    );
  }
  return (
    <PrizePoolCard amount={normalisePrizeAmount(form.prizeMoneyAmount)}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 font-headline text-xl font-black text-primary leading-tight">
            <span>$</span>
            <input value={form.prizeMoneyAmount} onChange={e => update({ prizeMoneyAmount: e.target.value })}
              placeholder="2,000" aria-label="Total prize pool"
              className={`${ghostInput} w-32 text-primary font-black`} />
            <span className="whitespace-nowrap">prize pool</span>
          </div>
          <input value={form.prizeMoneyDetails} onChange={e => update({ prizeMoneyDetails: e.target.value })}
            placeholder="How it's awarded, e.g. top 3 per division" aria-label="How the prize pool is awarded"
            className={`${ghostInput} w-full !py-2 font-headline text-[11px] font-medium uppercase tracking-widest text-muted`} />
        </div>
        <button type="button" onClick={() => update({ prizeMoney: false })} aria-label="Remove prize pool"
          className="w-8 h-8 rounded-full text-muted hover:text-primary hover:bg-white/5 flex items-center justify-center transition-colors shrink-0">
          <X className="w-4 h-4" />
        </button>
      </div>
    </PrizePoolCard>
  );
}

/**
 * The fees on one paid ticket. The page shows only the advertised price; the
 * breakdown sits in an info bubble beside it (#579), since a grid of four
 * figures read as if athletes would see the checkout total instead of the
 * price the organiser typed in.
 */
function FeeBreakdown({ price, feeStructure, teamSize }: {
  price: string; feeStructure: FormState["feeStructure"]; teamSize?: number | null;
}) {
  const p = parseFloat(price);
  if (!price || price === "0" || isNaN(p) || p <= 0) return null;
  // The same arithmetic checkout charges, so the preview matches the real
  // payout to the cent: the Stripe fee is estimated on the whole charge,
  // booking fee included, and the organiser absorbs it (#470). A team ticket
  // is one payment, so it carries one Stripe fee, not one per member.
  const priceCents = Math.round(p * 100);
  const fees = ticketFeeBreakdown(priceCents, feeStructure, teamSize ?? 1);
  const eachPays = ticketFeeBreakdown(priceCents, feeStructure).athletePaysCents;
  const fmt = (cents: number) => `A$${(cents / 100).toFixed(2)}`;
  const advertised = fmt(priceCents);
  const feeOnTop = eachPays > priceCents;
  const row = (label: string, value: string, note?: string) => (
    <span className="flex items-baseline justify-between gap-4" data-fee-row={label}>
      <span>
        <span className="block font-headline text-[10px] font-bold uppercase tracking-widest text-muted">{label}</span>
        {note && <span className="block font-headline text-[9px] uppercase tracking-widest text-muted-dark">{note}</span>}
      </span>
      <span className="font-headline text-[13px] font-bold text-light tabular-nums">{value}</span>
    </span>
  );
  return (
    <div className="flex items-center gap-1.5" data-testid="fee-breakdown">
      <p className="font-headline text-[11px] uppercase tracking-widest text-muted">
        Advertised at <span className="text-light font-bold tabular-nums">{advertised}</span>
        {teamSize ? " per person" : ""} on your event page
      </p>
      <InfoTip label="Fees and payout">
        <span className="block" data-testid="fee-breakdown-details">
          <span className="block mb-2.5">
            {advertised} stays the price athletes see on your event page.{" "}
            {feeOnTop
              ? "The Startline booking fee is added at checkout, so the athlete pays the total below."
              : "You cover the Startline booking fee, so athletes pay the advertised price."}
          </span>
          <span className="block space-y-1.5">
            {row(teamSize ? "Team pays" : "Athlete pays", fmt(fees.athletePaysCents), teamSize ? `Team of ${teamSize}` : "At checkout")}
            {row("Startline fee", fmt(fees.platformFeeCents))}
            {row("Stripe fee", fmt(fees.stripeFeeCents), "Estimate, from your payout")}
            {row("You receive", fmt(fees.organiserReceivesCents), "After fees")}
          </span>
          {teamSize && (
            <span className="block mt-2.5 font-headline text-[10px] uppercase tracking-widest text-muted" data-testid="fee-breakdown-team">
              A team of {teamSize} pays {fmt(fees.athletePaysCents)} in one payment · {fmt(eachPays)} per person
            </span>
          )}
        </span>
      </InfoTip>
    </div>
  );
}

/** A labelled field in a ticket card: the label above, with its guidance in an info bubble beside it. */
function TicketField({ label, htmlFor, required, info, className = "", children }: {
  label: string; htmlFor?: string; required?: boolean; info?: ReactNode; className?: string; children: ReactNode;
}) {
  const Label = htmlFor ? "label" : "p";
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-center gap-1.5 mb-1.5">
        <Label htmlFor={htmlFor} className="block font-headline text-[10px] font-bold uppercase tracking-widest text-light">
          {label}{required && <RequiredMark />}
        </Label>
        {info && <InfoTip label={label}>{info}</InfoTip>}
      </div>
      {children}
    </div>
  );
}

const ticketInput = `${inputCls} !py-2.5 text-[14px]`;

/**
 * The Pricing section: one card per ticket category, filled in top to bottom
 * (name, price, how many), so a first-time organiser can follow it without
 * knowing the page. Wave start and closing date are tucked behind a link.
 */
export function TicketsEditor({ form, update, missing }: Props & { missing?: string }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const updateWave = (i: number, patch: Partial<Wave>) => {
    const waves = [...form.waves]; waves[i] = { ...waves[i], ...patch }; update({ waves });
  };
  const removeWave = (i: number) => {
    update({ waves: form.waves.filter((_, j) => j !== i) });
    setExpanded(new Set());
  };
  const addWave = () => update({ waves: [...form.waves, EMPTY_WAVE] });
  const toggle = (i: number) => setExpanded(prev => {
    const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next;
  });
  const quantities = form.waves.map(waveQty);
  const allLimited = quantities.length > 0 && quantities.every(q => q !== null);
  const totalTickets = quantities.reduce<number>((sum, q, i) => sum + (waveTeamSize(form.waves[i]) ? 0 : q ?? 0), 0);
  const totalTeams = quantities.reduce<number>((sum, q, i) => sum + (waveTeamSize(form.waves[i]) ? q ?? 0 : 0), 0);
  const totalPeople = allLimited ? eventCap(form) ?? 0 : 0;

  return (
    <Region id="tickets" missing={missing}>
      <SectionHeading required info={
        <InfoTip label="Pricing">
          Add each ticket athletes can buy, such as General entry or Early bird. Athletes see the name and price.
        </InfoTip>
      }>Pricing</SectionHeading>

      <div className="space-y-3">
        {form.waves.map((w, i) => {
          const open = expanded.has(i) || !!(w.startTime || w.closes);
          const free = w.price === "0";
          const labelMissing = !!missing && !w.label.trim();
          const priceMissing = !!missing && !free && !(parseFloat(w.price) >= 0);
          const id = `ticket-${i}`;
          const teamSize = waveTeamSize(w);
          // Each ticket says who it is for. The event's format follows from
          // the tickets, so there is nothing to pick first.
          const isTeam = w.teamSize !== "";
          const teamSizeBad = isTeam && teamSize === null && (!!missing || w.teamSize.length > 0);
          return (
            <div key={i} data-testid="ticket-row" className="bg-dark rounded-xl border border-dark-lighter p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 min-w-0">
                  <span className="font-headline text-[11px] font-bold uppercase tracking-widest text-primary">
                    Ticket {i + 1}
                  </span>
                  {/* Who the ticket is for. The event's format follows from these. */}
                  <div role="radiogroup" aria-label="Who this ticket is for" className="inline-flex rounded-md border border-dark-lighter p-0.5">
                    {([["individual", "Individual"], ["team", "Team"]] as const).map(([v, l]) => {
                      const on = v === "team" ? isTeam : !isTeam;
                      return (
                        <button key={v} type="button" role="radio" aria-checked={on}
                          onClick={() => updateWave(i, { teamSize: v === "team" ? (w.teamSize || "2") : "" })}
                          className={`rounded px-3 py-1 font-headline text-[10px] font-bold uppercase tracking-widest transition-colors ${
                            on ? "bg-primary text-darker" : "text-muted hover:text-primary"
                          }`}>
                          {l}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {form.waves.length > 1 && (
                  <button type="button" onClick={() => removeWave(i)} aria-label="Remove this ticket category"
                    className="inline-flex items-center gap-1.5 font-headline text-[10px] font-bold uppercase tracking-widest text-muted hover:text-primary transition-colors">
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_200px] gap-4">
                <TicketField label="Ticket name" htmlFor={`${id}-name`} required
                  info="What athletes choose at checkout, such as General entry or Early bird.">
                  <input id={`${id}-name`} value={w.label} onChange={e => updateWave(i, { label: e.target.value })}
                    placeholder="e.g. General entry" aria-label="Ticket category name"
                    className={`${ticketInput} ${labelMissing ? "!border-orange-400/70" : ""}`} />
                </TicketField>

                <TicketField label={isTeam ? "Price per person" : "Price"} htmlFor={`${id}-price`} required
                  info={isTeam
                    ? "What each team member pays, in Australian dollars. A team pays this times the team size. Tap Free if it costs nothing."
                    : "What athletes pay for this ticket, in Australian dollars. Tap Free if it costs nothing."}>
                  <div className="flex items-stretch gap-2">
                    {/* The price field stays put when the ticket is free, blanked out, so the row never changes shape. */}
                    <div className={`relative flex-1 transition-opacity ${free ? "opacity-40" : ""}`}>
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 font-headline text-[13px] text-muted pointer-events-none">A$</span>
                      <input id={`${id}-price`} value={free ? "" : w.price} inputMode="decimal" placeholder="0.00" aria-label="Ticket price"
                        disabled={free}
                        onChange={e => updateWave(i, { price: e.target.value.replace(/[^\d.]/g, "") })}
                        className={`${ticketInput} !pl-10 tabular-nums disabled:cursor-not-allowed ${priceMissing ? "!border-orange-400/70" : ""}`} />
                    </div>
                    <button type="button" aria-pressed={free} onClick={() => updateWave(i, { price: free ? "" : "0" })}
                      className={`shrink-0 rounded-md border px-3 font-headline text-[10px] font-bold uppercase tracking-widest transition-colors ${
                        free ? "border-primary bg-primary text-darker" : "border-dark-lighter text-muted hover:text-primary hover:border-primary/40"
                      }`}>
                      Free
                    </button>
                  </div>
                </TicketField>
              </div>

              {isTeam && (
                <div data-testid="ticket-team">
                  <TicketField label="People per team" htmlFor={`${id}-team-size`} required className="sm:max-w-[260px]"
                    info={`How many athletes make up one team, from ${MIN_TEAM_SIZE} to ${MAX_TEAM_SIZE}. Two is shown to athletes as Pairs. The buyer names the first member at checkout and can add the rest later.`}>
                    <input id={`${id}-team-size`} value={w.teamSize} inputMode="numeric" placeholder="e.g. 4" aria-label="People per team"
                      onChange={e => updateWave(i, { teamSize: e.target.value.replace(/\D/g, "").slice(0, 2) })}
                      className={`${ticketInput} tabular-nums ${teamSizeBad ? "!border-orange-400/70" : ""}`} />
                    {teamSizeBad && (
                      <p className="mt-1.5 text-[12px] text-orange-300">Teams can have {MIN_TEAM_SIZE} to {MAX_TEAM_SIZE} people. For one person, choose Individual.</p>
                    )}
                  </TicketField>
                </div>
              )}

              <TicketField label={isTeam ? "Teams available" : "Tickets available"} htmlFor={`${id}-qty`} className="sm:max-w-[260px]"
                info={isTeam
                  ? "How many teams you will take on this ticket. Leave blank for no limit. Only you see this number, and sales stop when it runs out."
                  : "How many of this ticket you will sell. Leave blank for no limit. Only you see this number, and sales stop when it runs out."}>
                <div className="relative">
                  <input id={`${id}-qty`} value={w.qty} inputMode="numeric" placeholder="No limit" aria-label={isTeam ? "Teams available" : "Tickets available"}
                    onChange={e => updateWave(i, { qty: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                    className={`${ticketInput} !pr-10 tabular-nums`} />
                  <EyeOff className="w-4 h-4 text-muted absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                </div>
              </TicketField>

              {open ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <TicketField label="Wave start time" info="Optional. When athletes on this ticket start. Leave blank to use the event start time.">
                    <TimePicker value={w.startTime} onChange={v => updateWave(i, { startTime: v })} placeholder="Same as event start" ariaLabel="Wave start time" />
                  </TicketField>
                  <TicketField label="Sales close" info="Optional. The last day this ticket can be bought. Leave blank to sell it until the event.">
                    <DatePicker value={w.closes} onChange={v => updateWave(i, { closes: v })} placeholder="Open until the event" disablePast={false} maxDate={form.endDate || form.date} />
                  </TicketField>
                  {!(w.startTime || w.closes) && (
                    <button type="button" onClick={() => toggle(i)}
                      className="sm:col-span-2 justify-self-start inline-flex items-center gap-1 font-headline text-[10px] font-bold uppercase tracking-widest text-muted hover:text-primary transition-colors">
                      <ChevronUp className="w-3 h-3" /> Hide
                    </button>
                  )}
                </div>
              ) : (
                <button type="button" onClick={() => toggle(i)} aria-expanded={false}
                  className="inline-flex items-start gap-1.5 text-left font-headline text-[10px] font-bold uppercase tracking-widest text-muted hover:text-primary transition-colors">
                  <Plus className="w-3 h-3 mt-px shrink-0" />
                  <span>Wave start or sales close <span className="text-muted-dark">· Optional</span></span>
                </button>
              )}

              {form.registrationType === "startline" && <FeeBreakdown price={w.price} feeStructure={form.feeStructure} teamSize={teamSize} />}
            </div>
          );
        })}

        {allLimited && (
          <p className="px-1 font-headline text-[10px] uppercase tracking-widest text-muted" data-testid="ticket-total">
            {totalTeams > 0
              ? <>{[
                  `${totalTeams.toLocaleString()} team${totalTeams === 1 ? "" : "s"}`,
                  ...(totalTickets > 0 ? [`${totalTickets.toLocaleString()} individual ticket${totalTickets === 1 ? "" : "s"}`] : []),
                ].join(" + ")} · up to {totalPeople.toLocaleString()} athletes · registrations close when they sell out</>
              : <>{totalTickets.toLocaleString()} ticket{totalTickets === 1 ? "" : "s"} in total · registrations close when they sell out</>}
          </p>
        )}
        {!allLimited && form.cap && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] px-4 py-3" data-testid="legacy-cap">
            <p className="text-[12.5px] text-muted-light leading-relaxed">
              This event also has an overall limit of <span className="font-bold text-light">{parseInt(form.cap).toLocaleString()} entries</span>,
              set before ticket quantities. Give every ticket a quantity to replace it, or remove it.
            </p>
            <button type="button" onClick={() => update({ cap: "" })}
              className="font-headline text-[10px] font-bold uppercase tracking-widest text-light hover:text-primary transition-colors">
              Remove limit
            </button>
          </div>
        )}

        <button type="button" onClick={addWave}
          className="w-full border border-dashed border-dark-lighter rounded-xl py-3 font-headline text-[12px] uppercase tracking-widest text-light hover:text-primary hover:border-primary/40 flex items-center justify-center gap-2 transition-colors">
          <Plus className="w-4 h-4" /> Add another ticket
        </button>
      </div>
      {missing && <MissingHint message={missing} />}
    </Region>
  );
}

function GalleryThumb({ src, onRemove }: { src: string; onRemove: () => void }) {
  return (
    <div className="relative aspect-video rounded-xl overflow-hidden bg-dark">
      <Image src={src} alt="" fill unoptimized={src.startsWith("blob:")} sizes="(max-width: 640px) 50vw, 33vw" className="object-cover" />
      <button type="button" onClick={onRemove} aria-label="Remove photo"
        className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-dark/80 text-light hover:text-primary flex items-center justify-center transition-colors">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

/** Gallery, laid out like the public one. `photoSrcs` are the new files' object URLs. */
export function GalleryEditor({ form, update, photoSrcs }: Props & { photoSrcs: string[] }) {
  const [error, setError] = useState("");
  const count = form.photoUrls.length + form.photos.length;
  const add = (list: FileList | null) => {
    const picked = Array.from(list ?? []).filter(f => (TYPE_MIMES.photo as readonly string[]).includes(f.type));
    const files = picked.filter(f => f.size <= MAX_PHOTO_BYTES);
    const rejected = picked.filter(f => f.size > MAX_PHOTO_BYTES);
    setError(rejected.length ? oversizedMessage(rejected, MAX_PHOTO_BYTES, "Images") : "");
    const remaining = MAX_GALLERY_PHOTOS - count;
    if (files.length && remaining > 0) update({ photos: [...form.photos, ...files.slice(0, remaining)] });
  };

  return (
    <div>
      <div className="flex items-baseline justify-between">
        <SectionHeading info={
          <InfoTip label="Gallery">
            Photos of the venue, the atmosphere or past editions. Up to {MAX_GALLERY_PHOTOS}, as JPG, PNG or WebP.
          </InfoTip>
        }>Gallery</SectionHeading>
        <span className="font-headline text-[10px] uppercase tracking-widest text-muted">{count}/{MAX_GALLERY_PHOTOS} · Optional</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3">
        {form.photoUrls.map((url, i) => (
          <GalleryThumb key={url} src={url} onRemove={() => update({ photoUrls: form.photoUrls.filter((_, j) => j !== i) })} />
        ))}
        {form.photos.map((file, i) => photoSrcs[i] ? (
          <GalleryThumb key={`${file.name}-${file.lastModified}-${i}`} src={photoSrcs[i]}
            onRemove={() => update({ photos: form.photos.filter((_, j) => j !== i) })} />
        ) : null)}
        {count < MAX_GALLERY_PHOTOS && (
          <label className="aspect-video rounded-xl border-2 border-dashed border-dark-lighter hover:border-primary/40 flex flex-col items-center justify-center cursor-pointer transition-colors">
            <Plus className="w-5 h-5 text-primary mb-1" />
            <span className="font-headline text-[10px] font-bold uppercase tracking-widest text-light">Add photos</span>
            <input type="file" accept={TYPE_MIMES.photo.join(",")} multiple className="sr-only" aria-label="Gallery photos"
              onChange={e => { add(e.target.files); e.target.value = ""; }} />
          </label>
        )}
      </div>
      {error && <p className="font-headline text-[10px] uppercase tracking-widest text-red-400 mt-1.5">{error}</p>}
    </div>
  );
}

/** The organisation's contact details and its setting for which to show. */
export type OrganiserContactDefaults = {
  details: OrganiserContact;
  visibility: ContactVisibility;
};

/**
 * Which organiser contact details this event shows, between the gallery and
 * reviews where athletes will see them. Each starts on the organisation's
 * setting; a tap sets it for this event only.
 *
 * `organisation` is absent in the admin portal, which edits on behalf of an
 * organisation whose details it does not load here: the switches still work,
 * there is just no preview.
 */
export function ContactEditor({ form, update, organisation }: Props & { organisation?: OrganiserContactDefaults }) {
  const base = organisation?.visibility ?? { name: true, email: true, phone: false };
  const shown = effectiveVisibility(base, form.contactShow);
  const overridden = CONTACT_FIELDS.some(({ field }) => form.contactShow[field] !== null);
  const toggle = (field: ContactField) => {
    const next = !shown[field];
    // Back on the organisation's value means following it again, so a later
    // change in Settings still reaches this event.
    update({ contactShow: { ...form.contactShow, [field]: next === base[field] ? null : next } });
  };
  const preview: OrganiserContact | null = organisation ? {
    name:  shown.name  ? organisation.details.name  : null,
    email: shown.email ? organisation.details.email : null,
    phone: shown.phone ? organisation.details.phone : null,
    // No switch: Instagram shows wherever it is set (lib/organiser-contact.ts).
    instagram: organisation.details.instagram,
  } : null;
  const hasPreview = !!preview && hasContact(preview);

  // The details themselves belong to the organisation, so they are edited in
  // Settings, opened over the editor (#579). A save there reloads the page's
  // server data, which carries the new details into the preview without
  // touching what has been typed into the listing.
  const router = useRouter();
  const { open: openSettings, profileSavedAt } = useSettings();
  const seenSave = useRef(profileSavedAt);
  useEffect(() => {
    if (profileSavedAt === seenSave.current) return;
    seenSave.current = profileSavedAt;
    router.refresh();
  }, [profileSavedAt, router]);

  return (
    <div id="region-contact" data-testid="contact-editor">
      <SectionHeading info={
        <InfoTip label="Contact the organiser">
          Athletes see these on this page and on their ticket. Tap a detail to show or hide it on this
          event. Your Instagram shows whenever it is set. Edit contact details changes them for your
          whole organisation.
        </InfoTip>
      }>
        Contact the organiser
      </SectionHeading>
      <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Contact details to show">
        {CONTACT_FIELDS.map(({ field, label }) => {
          const value = organisation?.details[field];
          return (
            <button key={field} type="button" aria-pressed={shown[field]} onClick={() => toggle(field)}
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 font-headline text-[11px] font-bold uppercase tracking-widest transition-colors ${
                shown[field]
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-dark-lighter text-muted hover:border-primary/40 hover:text-light"
              }`}>
              {shown[field] ? <Check className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              {label}
              {organisation && !value && <span className="text-muted-dark font-medium normal-case tracking-normal">not set</span>}
            </button>
          );
        })}
      </div>
      {hasPreview ? (
        <OrganiserContactDetails contact={preview!} inert />
      ) : (
        <p className="rounded-xl border border-dashed border-dark-lighter px-5 py-4 font-headline text-[11px] uppercase tracking-widest text-muted">
          {organisation ? "No contact details are shown on this event." : "Uses the organisation's contact details."}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="font-headline text-[12px] uppercase tracking-widest text-muted">
          {overridden ? (
            <>
              Set for this event ·{" "}
              <button type="button" onClick={() => update({ contactShow: NO_CONTACT_OVERRIDE })}
                className="text-light hover:text-primary underline underline-offset-2 transition-colors">
                Reset to organisation default
              </button>
            </>
          ) : "Following your organisation's setting"}
        </p>
        {organisation && (
          <button type="button" onClick={() => openSettings("organisation")}
            className="inline-flex items-center gap-1.5 rounded-full border border-dark-lighter px-3.5 py-1.5 font-headline text-[11px] font-bold uppercase tracking-widest text-light hover:border-primary/60 hover:text-primary transition-colors">
            <Pencil className="w-3.5 h-3.5" /> Edit contact details
          </button>
        )}
      </div>
    </div>
  );
}

export function ReviewsPlaceholder() {
  return (
    <div>
      <SectionHeading>Reviews</SectionHeading>
      <p className="rounded-xl border border-dashed border-dark-lighter px-5 py-4 font-headline text-[11px] uppercase tracking-widest text-muted">
        Reviews of your organisation appear here automatically.
      </p>
    </div>
  );
}

/* ── Sidebar ───────────────────────────────────────────────── */

/** The register buttons as athletes see them, with how registration works beneath. */
export function RegistrationEditor({ form, update, missing }: Props & { missing?: string }) {
  const external = form.registrationType === "external";
  const freeRsvp = isFreeEvent(form.waves) && !external;
  return (
    <div className="flex flex-col gap-3">
      <Button asChild variant="machined" size="ctaLg">
        <span aria-disabled="true">
          {freeRsvp ? "I'm going" : "Register Now"}
          {external ? <ExternalLink className="w-4 h-4" /> : <Ticket className="w-4 h-4" />}
        </span>
      </Button>

      <Region id="registration" missing={missing}>
        <div className="rounded-xl border border-dashed border-dark-lighter p-4">
          <div className="flex items-center gap-1.5 mb-2.5">
            <p className="font-headline text-[10px] font-bold uppercase tracking-widest text-light">How athletes register</p>
            <InfoTip label="How athletes register">
              {external
                ? "The Register button sends athletes to your own page. Paste its full address below."
                : "Athletes register and pay on Startline, and pay the fee at checkout. Startline fee: 3.95% + A$1.45 per ticket."}
            </InfoTip>
          </div>
          <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2">
            {([
              { value: "startline", title: "Startline",        sub: "Managed here"     },
              { value: "external",  title: "External website", sub: "Your own page"    },
            ] as const).map(({ value, title, sub }) => {
              const on = form.registrationType === value;
              return (
                <button key={value} type="button" aria-pressed={on} onClick={() => update({ registrationType: value })}
                  className={optionCard(on)}>
                  <span className={`font-headline text-[12px] font-bold uppercase tracking-widest ${on ? "text-primary" : "text-light"}`}>{title}</span>
                  <span className="font-headline text-[10px] uppercase tracking-widest text-muted">{sub}</span>
                </button>
              );
            })}
          </div>
          {external ? (
            <input value={form.registrationUrl} onChange={e => update({ registrationUrl: e.target.value })} required
              placeholder="https://yourorg.com/events/sydney-2026" aria-label="Registration URL"
              className={`${inputCls} mt-3 !py-2.5 text-[13px] ${missing ? "!border-orange-400/60" : ""}`} />
          ) : null}
          {missing && <MissingHint message={missing} />}
        </div>
      </Region>
    </div>
  );
}

export const AUS_STATES: [AusState, string, string][] = [
  ["nsw", "NSW", "New South Wales"],
  ["vic", "VIC", "Victoria"],
  ["qld", "QLD", "Queensland"],
  ["wa",  "WA",  "Western Australia"],
  ["sa",  "SA",  "South Australia"],
  ["tas", "TAS", "Tasmania"],
  ["act", "ACT", "Australian Capital Territory"],
  ["nt",  "NT",  "Northern Territory"],
];

/** The Event Details card, every row editable where it sits. */
export function DetailsEditor({ form, update, openRow, onToggle, onNext, nextLabel, missingFor }: Props & {
  openRow: RegionId | null;
  onToggle: (id: RegionId) => void;
  onNext: (id: RegionId) => void;
  nextLabel: (id: RegionId) => string | null;
  missingFor: (id: RegionId) => string | undefined;
}) {
  const row = (id: RegionId) => ({
    id, open: openRow === id, onToggle: () => onToggle(id), missing: missingFor(id),
    onNext: () => onNext(id), nextLabel: nextLabel(id),
  });
  const timeInvalid = !!(form.startTime && form.endTime && form.endTime <= form.startTime);
  // Inline, only once there is enough typed to judge: the first few letters
  // of an address are not yet an error. The checklist still holds the rest.
  const locationErrors = locationFieldErrors({
    ...form,
    address: form.address.trim().length >= 5 ? form.address : "",
    city: form.city.trim().length >= 2 ? form.city : "",
  });
  const disciplineCats = DISCIPLINE_CATS[form.discipline as Discipline];
  const showDivisions = !!disciplineCats || form.categories.length > 0;

  return (
    <div className="space-y-2.5">
      <EditableDetail {...row("date")} label="Date" placeholder="Add the event date"
        value={form.date ? <DetailValue>{dateLabel(form)}</DetailValue> : null}>
        <MiniField label="Event date(s)" info="Pick one day for a single-day event. For a multi-day event, tap the start date and then the end date.">
          <DatePicker
            value={form.date} onChange={v => update({ date: v })}
            rangeEnd={form.endDate} onChangeEnd={v => update({ endDate: v })}
            placeholder="Pick start date"
          />
        </MiniField>
        {form.endDate && form.endDate !== form.date && (
          <button type="button" onClick={() => update({ endDate: "" })}
            className="font-headline text-[10px] uppercase tracking-widest text-light hover:text-primary transition-colors flex items-center gap-1">
            <X className="w-3 h-3" /> Make single-day event
          </button>
        )}
      </EditableDetail>

      <EditableDetail {...row("time")} label="Time" placeholder="Add the start time"
        value={form.startTime ? <DetailValue>{fmt24to12(form.startTime)}{form.endTime && ` — ${fmt24to12(form.endTime)}`}</DetailValue> : null}>
        <MiniField label="Start time" info="When the first wave starts. A ticket can have its own start time, set under Pricing.">
          <TimePicker value={form.startTime} onChange={v => update({ startTime: v })} ariaLabel="Start time" />
        </MiniField>
        <MiniField label="Cut-off time" hint="Optional" info="When the course closes. Leave it blank if there is no cut-off.">
          <TimePicker value={form.endTime} onChange={v => update({ endTime: v })} placeholder="Select end time" ariaLabel="Cut-off time" />
          {timeInvalid && (
            <p className="font-headline text-[10px] uppercase tracking-widest text-red-400 mt-1.5">End time must be after start time.</p>
          )}
        </MiniField>
      </EditableDetail>

      {/* Shown as they type: only what is filled in and does not look like a place. */}
      <EditableDetail {...row("location")} label="Location" placeholder="Add the venue"
        value={form.address || form.venue || form.city ? (
          <>
            <DetailValue>{form.venue || form.city || "Venue"}</DetailValue>
            {form.address && <DetailSub>{form.address}</DetailSub>}
            {(form.city || form.state) && <DetailSub>{[form.city, form.state ? STATE_LABELS[form.state] : ""].filter(Boolean).join(", ")}</DetailSub>}
          </>
        ) : null}>
        <MiniField label="Street address" error={locationErrors.address}>
          <AddressAutocomplete
            value={form.address} onChange={raw => update({ address: raw })}
            onSelect={({ address, city, state, venue, latitude, longitude }) => {
              update({
                ...(address && { address }),
                ...(city    && { city }),
                ...(state   && { state: state as AusState }),
                ...(venue   && { venue }),
                ...(latitude != null && longitude != null ? { latitude, longitude } : {}),
              });
            }}
            placeholder="Start typing an address…"
            className={inputCls}
          />
        </MiniField>
        <LocationPreviewMap
          latitude={form.latitude}
          longitude={form.longitude}
          label={[form.venue, form.city, form.state?.toUpperCase()].filter(Boolean).join(", ") || undefined}
        />
        <MiniField label="Venue name" hint="Optional" error={locationErrors.venue} info="The name athletes know the place by, such as a park or stadium. It replaces the city on the banner.">
          <input value={form.venue} onChange={e => update({ venue: e.target.value })}
            placeholder="Sydney Olympic Park" className={inputCls} />
        </MiniField>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3">
          <MiniField label="City" error={locationErrors.city}>
            <SuburbAutocomplete
              value={form.city}
              onChange={city => update({ city })}
              onStateChange={state => { if (!form.state) update({ state: state as AusState }); }}
              placeholder="e.g. Melbourne"
              className={inputCls}
            />
          </MiniField>
          <MiniField label="State">
            <SelectMenu
              value={form.state}
              onChange={v => update({ state: v as AusState })}
              placeholder="Select state…"
              ariaLabel="State"
              options={AUS_STATES.map(([v, abbr, full]) => ({ value: v, label: abbr, hint: full }))}
            />
          </MiniField>
        </div>
      </EditableDetail>

      {/* Not chosen: it follows the tickets, each set to Individual or Team
          under Pricing (#541). */}
      <Region id="format">
        <div className="-mx-3 px-3 py-2" data-testid="event-format">
          <DetailLabel>Format</DetailLabel>
          <DetailValue>{ticketFormatLabel(form.waves) ?? "Individual"}</DetailValue>
          <p className="font-headline text-[10px] uppercase tracking-widest text-muted mt-1">
            Set by your tickets
          </p>
        </div>
      </Region>

      {showDivisions && (
        <EditableDetail {...row("divisions")} label="Divisions" placeholder="Choose the divisions" required={!!disciplineCats}
          value={form.categories.length ? (
            <div className="flex flex-wrap gap-1.5 mt-0.5">
              {form.categories.map(c => (
                <span key={c} className="font-headline text-[11px] font-bold uppercase tracking-widest text-light border border-dark-lighter px-2.5 py-1 rounded-full">{c}</span>
              ))}
            </div>
          ) : null}>
          <DivisionsPicker form={form} update={update} />
        </EditableDetail>
      )}

      <EditableDetail {...row("intensity")} label="Intensity" placeholder="Choose an intensity"
        value={form.level ? <DetailValue>{formatLevel(form.level)}</DetailValue> : null}>
        <div className="grid grid-cols-2 gap-2">
          {INTENSITY_LEVELS.map(l => {
            const on = form.level === l.v;
            return (
              <button key={l.v} type="button" aria-pressed={on} onClick={() => update({ level: l.v })} className={optionCard(on)}>
                <span className={`font-headline text-[14px] font-black italic tracking-tighter ${on ? "text-primary" : "text-light"}`}>{l.l}</span>
                <span className="font-headline text-[10px] uppercase tracking-widest text-muted">{l.d}</span>
              </button>
            );
          })}
        </div>
      </EditableDetail>

    </div>
  );
}

function DivisionsPicker({ form, update }: Props) {
  const [custom, setCustom] = useState<string | null>(null);
  const presets = DISCIPLINE_CATS[form.discipline as Discipline] ?? [];
  const toggle = (c: string) => {
    const s = new Set(form.categories); if (s.has(c)) s.delete(c); else s.add(c);
    update({ categories: [...s] });
  };
  const commit = () => {
    const val = (custom ?? "").trim();
    if (val && !form.categories.includes(val)) update({ categories: [...form.categories, val] });
    setCustom(null);
  };
  return (
    <div className="flex flex-wrap gap-2">
      {presets.map(c => (
        <button key={c} type="button" aria-pressed={form.categories.includes(c)} onClick={() => toggle(c)} className={chip(form.categories.includes(c))}>
          {form.categories.includes(c) && <Check className="w-3 h-3 inline mr-1" />}{formatDivisionLabel(c)}
        </button>
      ))}
      {form.categories.filter(c => !presets.includes(c)).map(c => (
        <button key={c} type="button" aria-pressed onClick={() => toggle(c)} className={chip(true)}>
          <Check className="w-3 h-3 inline mr-1" />{formatDivisionLabel(c)}
        </button>
      ))}
      {custom !== null ? (
        <div className="flex items-center gap-2">
          <input autoFocus type="text" value={custom} onChange={e => setCustom(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commit(); } if (e.key === "Escape") setCustom(null); }}
            placeholder="e.g. Masters 45+" aria-label="Custom division" className={`${inputCls} !py-2 w-36 text-[12px]`} />
          <button type="button" onClick={commit} className={chip(true)}>Add</button>
        </div>
      ) : (
        <button type="button" onClick={() => setCustom("")} className={chip(false)}>
          <Plus className="w-3 h-3 inline mr-1" /> Custom…
        </button>
      )}
    </div>
  );
}

/** Event information PDFs, as the downloads card athletes see. */
export function InformationEditor({ form, update }: Props) {
  const [error, setError] = useState("");
  const pdfs = form.informationPdfs;
  const add = (list: FileList | null) => {
    const picked = Array.from(list ?? []).filter(f => f.type === "application/pdf");
    const files = picked.filter(f => f.size <= MAX_PDF_BYTES);
    const rejected = picked.filter(f => f.size > MAX_PDF_BYTES);
    setError(rejected.length ? oversizedMessage(rejected, MAX_PDF_BYTES, "PDFs") : "");
    const remaining = MAX_INFO_PDFS - pdfs.length;
    if (files.length && remaining > 0) {
      update({ informationPdfs: [...pdfs, ...files.slice(0, remaining).map(f => ({ file: f, url: "", label: "", name: f.name }))] });
    }
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= pdfs.length) return;
    const next = [...pdfs]; [next[i], next[j]] = [next[j], next[i]];
    update({ informationPdfs: next });
  };
  const picker = (label: string) => (
    <label className="flex items-center justify-center gap-2 rounded-md border border-dashed border-dark-lighter hover:border-primary/40 px-4 py-3 cursor-pointer transition-colors">
      <Plus className="w-4 h-4 text-primary" />
      <span className="font-headline text-[10px] font-bold uppercase tracking-widest text-light">{label}</span>
      <input type="file" accept="application/pdf" multiple className="sr-only" aria-label="Event information PDFs"
        onChange={e => { add(e.target.files); e.target.value = ""; }} />
    </label>
  );

  return (
    <SidebarCard title="Event information" info={
      <InfoTip label="Event information">
        Optional. Course maps, info packs or athlete guides as PDFs, up to 15 MB each. Athletes can open them from the event page.
      </InfoTip>
    }>
      <ul className="space-y-2.5">
        {pdfs.map((pdf, i) => (
          <li key={pdf.file ? `${pdf.file.name}-${pdf.file.lastModified}-${i}` : `${pdf.url}-${i}`} className="flex items-start gap-2">
            <FileText className="w-4 h-4 text-primary shrink-0 mt-1.5" />
            <div className="min-w-0 flex-1">
              <input type="text" value={pdf.label} placeholder="Label (e.g. Course Map)" aria-label={`Label for ${pdf.file?.name ?? pdf.name ?? "PDF"}`}
                onChange={e => update({ informationPdfs: pdfs.map((p, j) => (j === i ? { ...p, label: e.target.value } : p)) })}
                className={`${ghostInput} w-full !py-1 !px-2 font-headline text-[12px] font-bold uppercase tracking-widest text-primary`} />
              <p className="font-headline text-[10px] uppercase tracking-widest text-muted truncate mt-0.5">{pdf.file?.name ?? pdf.name ?? "Event information PDF"}</p>
            </div>
            <div className="flex items-center shrink-0">
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"
                className="w-7 h-7 rounded text-muted hover:text-primary disabled:opacity-30 flex items-center justify-center"><ChevronUp className="w-4 h-4" /></button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === pdfs.length - 1} aria-label="Move down"
                className="w-7 h-7 rounded text-muted hover:text-primary disabled:opacity-30 flex items-center justify-center"><ChevronDown className="w-4 h-4" /></button>
              <button type="button" onClick={() => update({ informationPdfs: pdfs.filter((_, j) => j !== i) })} aria-label="Remove PDF"
                className="w-7 h-7 rounded text-muted hover:text-primary flex items-center justify-center"><X className="w-4 h-4" /></button>
            </div>
          </li>
        ))}
      </ul>
      {pdfs.length < MAX_INFO_PDFS && <div className={pdfs.length ? "mt-3" : ""}>{picker(pdfs.length ? "Add another PDF" : "Add PDFs")}</div>}
      {error && <p className="font-headline text-[10px] uppercase tracking-widest text-red-400 mt-1.5">{error}</p>}
    </SidebarCard>
  );
}

/**
 * The refund card. A listing uses the organisation's policy (Settings, under
 * Refunds) unless the organiser sets one for this event alone. Entries already
 * sold keep the policy they were sold under, whatever is chosen here.
 * `organisation` is undefined in the admin editor, where the card only shows.
 */
export function RefundCard({ form, update, missing, organisation }: {
  form: FormState;
  update?: Props["update"];
  missing?: string;
  organisation?: OrganisationRefund;
}) {
  const editable = !!update && organisation !== undefined;
  const following = form.refundFollowsOrg;
  const active = matchRefundPreset(form.refundTiers);
  const useOrganisation = () => update?.({
    refundFollowsOrg: true,
    ...(organisation ? { refundTiers: organisation.tiers, refundPolicy: organisation.notes } : {}),
  });

  return (
    <Region id="refund" missing={missing}>
      <SidebarCard title="Refund & Transfer Policy" info={
        <InfoTip label="Refund policy">
          Your organisation&apos;s policy from Settings, under Refunds, unless you set one for this
          event. Athletes keep the policy they bought under if you change it later.
        </InfoTip>
      }>
        {isFreeEvent(form.waves) ? (
          <p className="text-sm font-medium text-muted leading-relaxed">
            Not shown: every ticket is free, so there is nothing to refund.
          </p>
        ) : (
          <div data-testid="refund-card">
            {editable && (
              <p className="font-headline text-[10px] font-bold uppercase tracking-widest text-muted-dark mb-2">
                {following
                  ? organisation ? "Your organisation's policy" : "Startline's default until your organisation sets one"
                  : "This event's own policy"}
              </p>
            )}
            {editable && !following && (
              <div className="grid gap-2 mb-3" role="radiogroup" aria-label="Refund policy for this event">
                {REFUND_PRESETS.map((preset) => {
                  const selected = active?.id === preset.id;
                  return (
                    <button key={preset.id} type="button" role="radio" aria-checked={selected}
                      onClick={() => update?.({ refundTiers: preset.tiers })}
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                        selected ? "border-primary bg-primary/10" : "border-dark-lighter hover:border-primary/40"
                      }`}>
                      <span className={`font-headline text-[11px] font-bold uppercase tracking-widest ${selected ? "text-primary" : "text-light"}`}>
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <ul className="space-y-1">
              {describeTiers(form.refundTiers).map((line, i) => (
                <li key={i} className="text-sm font-medium text-muted leading-relaxed">{line}</li>
              ))}
            </ul>
            {editable && !following ? (
              <textarea value={form.refundPolicy} rows={2} aria-label="Refund notes for this event"
                onChange={(e) => update?.({ refundPolicy: e.target.value })}
                placeholder="Transfers, deferrals, or other notes athletes should see."
                className={`${ghostInput} w-full mt-2 text-sm`} />
            ) : (
              form.refundPolicy.trim() && <p className="text-sm font-medium text-muted leading-relaxed mt-2">{form.refundPolicy}</p>
            )}
            {editable && !following && (
              <p className="text-[12px] text-muted-dark leading-relaxed mt-2">{ACL_REFUND_NOTE}</p>
            )}
            {editable && (
              <button type="button" onClick={following ? () => update?.({ refundFollowsOrg: false }) : useOrganisation}
                className="mt-3 font-headline text-[10px] font-bold uppercase tracking-widest text-primary hover:text-light transition-colors">
                {following ? "Set a policy for this event" : "Use my organisation's policy"}
              </button>
            )}
          </div>
        )}
        {missing && <MissingHint message={missing} />}
      </SidebarCard>
    </Region>
  );
}

/** Object URLs for picked files, revoked when the files change. */
export function useObjectUrls(cover: File | null, coverUrl: string, photos: File[]) {
  const [coverSrc, setCoverSrc] = useState<string | null>(null);
  useEffect(() => {
    // Keyed on the file, not minted during render: a fresh URL per keystroke
    // used to revoke the one the committed <img> was still loading.
    const url = cover ? URL.createObjectURL(cover) : coverUrl || null;
    startTransition(() => setCoverSrc(url));
    return () => { if (url?.startsWith("blob:")) URL.revokeObjectURL(url); };
  }, [cover, coverUrl]);

  const [photoSrcs, setPhotoSrcs] = useState<string[]>([]);
  useEffect(() => {
    const urls = photos.map(f => URL.createObjectURL(f));
    startTransition(() => setPhotoSrcs(urls));
    return () => urls.forEach(u => URL.revokeObjectURL(u));
  }, [photos]);

  return { coverSrc, photoSrcs };
}
