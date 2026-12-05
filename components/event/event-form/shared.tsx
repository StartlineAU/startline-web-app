"use client";

import { useRef, useEffect } from "react";
import { sanitizeRichTextClient } from "@/lib/sanitize-html-client";
import { Bold, Italic, Underline } from "lucide-react";
import { DEFAULT_REFUND_TIERS, tiersAreValid, type RefundTier } from "@/lib/refund-policy";
import { isFreeEvent } from "@/lib/event-types";
import { NO_CONTACT_OVERRIDE, type ContactOverride } from "@/lib/organiser-contact";
import { teamSizeOf } from "@/lib/team-tickets";
import { firstLocationError } from "@/lib/event-location";

export type RegionId =
  | "cover" | "discipline" | "title"
  | "description" | "tickets"
  | "registration" | "date" | "time" | "location"
  | "format" | "divisions" | "intensity" | "refund";

export type Requirement = { row: string; region: RegionId; message: string };

export function waveIsComplete(w: { label: string; price: string }): boolean {
  const price = parseFloat(w.price);
  return w.label.trim().length > 0 && Number.isFinite(price) && price >= 0;
}

export type RequirementCheck = Requirement & { done: boolean };

export function requirementChecks(form: FormState): RequirementCheck[] {
  const checks: RequirementCheck[] = [];
  const check = (row: string, region: RegionId, done: boolean, message: string) =>
    checks.push({ row, region, done, message });
  const timeOrderBad = !!(form.startTime && form.endTime && form.endTime <= form.startTime);

  check("Cover image", "cover", !!(form.coverImage || form.coverImageUrl), "Upload a cover image");
  check("Category", "discipline", !!form.discipline, "Choose a category");
  check("Event title", "title", form.title.trim().length > 2, "Add an event name of at least 3 characters");
  check("Description", "description", stripHtml(form.description).length > 0, "Write the event description");
  check("Tickets & prices", "tickets", form.waves.length > 0 && form.waves.every(waveIsComplete),
    "Every ticket category needs a name and a price");
  if (form.waves.some((w) => w.teamSize !== "")) {
    check("Team tickets", "tickets", form.waves.every((w) => w.teamSize === "" || waveTeamSize(w) !== null),
      "Give every team ticket 2 to 10 people per team");
  }
  if (form.registrationType !== "startline") {
    check("Registration link", "registration", !!form.registrationUrl.trim(), "Add your registration link");
  }
  check("Date", "date", !!form.date, "Choose the event date");
  check("Start time", "time", !!form.startTime && !timeOrderBad,
    timeOrderBad ? "Cut-off time must be after the start time" : "Set a start time");
  const locationError = firstLocationError(form, { required: true });
  check("Venue address", "location", !locationError,
    locationError ?? "Add the street address, city and state");
  if (DISCIPLINE_CATS[form.discipline as Discipline]) {
    check("Divisions", "divisions", form.categories.length > 0, "Choose at least one division");
  }
  check("Intensity", "intensity", !!form.level, "Choose an intensity level");
  if (!isFreeEvent(form.waves)) {
    check("Refund policy", "refund", tiersAreValid(form.refundTiers), "Finish the refund policy");
  }
  return checks;
}

export function missingRequirements(form: FormState): Requirement[] {
  return requirementChecks(form).filter((c) => !c.done).map(({ row, region, message }) => ({ row, region, message }));
}

export type Discipline = "running" | "run_club" | "functional_fitness" | "other" | "";
export type Format     = "individual" | "team" | "both" | "";
export type Intensity  = "low" | "moderate" | "high" | "extreme" | "";
export type AusState   = "nsw" | "vic" | "qld" | "wa" | "sa" | "tas" | "act" | "nt" | "";

export interface Wave {
  label: string; price: string; closes: string; startTime: string; qty: string;
  teamSize: string;
}

export const EMPTY_WAVE: Wave = { label: "", price: "", closes: "", startTime: "", qty: "", teamSize: "" };

export function waveTeamSize(w: Pick<Wave, "teamSize">): number | null {
  return teamSizeOf({ teamSize: w.teamSize === "" ? undefined : Number(w.teamSize) });
}

export function waveQty(w: Pick<Wave, "qty">): number | null {
  const n = parseInt(w.qty, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function eventCap(form: Pick<FormState, "waves" | "cap">): number | null {
  const quantities = form.waves.map(waveQty);
  if (quantities.length > 0 && quantities.every((q): q is number => q !== null)) {
    return form.waves.reduce((sum, w, i) => sum + (quantities[i] as number) * (waveTeamSize(w) ?? 1), 0);
  }
  const legacy = parseInt(form.cap, 10);
  return Number.isFinite(legacy) && legacy > 0 ? legacy : null;
}

export interface InfoPdf {
  file: File | null;
  url: string;
  label: string;
  name: string;
}

export interface FormState {
  title: string;
  discipline: Discipline;
  description: string;
  format: Format;
  level: Intensity;
  categories: string[];
  cap: string;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  address: string;
  city: string;
  state: AusState;
  latitude: number | null;
  longitude: number | null;
  waves: Wave[];
  prizeMoney: boolean;
  prizeMoneyAmount: string;
  prizeMoneyDetails: string;
  refundTiers: RefundTier[];
  refundPolicy: string;
  refundFollowsOrg: boolean;
  registrationType: "startline" | "external";
  feeStructure: "athlete" | "organiser";
  registrationUrl: string;
  coverImage: File | null;
  coverImageUrl: string;
  coverPosition: string;
  informationPdfs: InfoPdf[];
  photos: File[];
  photoUrls: string[];
  contactShow: ContactOverride;
}

export const INITIAL: FormState = {
  title: "", discipline: "", description: "",
  format: "", level: "", categories: [], cap: "",
  date: "", endDate: "", startTime: "", endTime: "",
  venue: "", address: "", city: "", state: "", latitude: null, longitude: null,
  waves: [EMPTY_WAVE],
  prizeMoney: false, prizeMoneyAmount: "", prizeMoneyDetails: "",
  refundTiers: DEFAULT_REFUND_TIERS, refundPolicy: "", refundFollowsOrg: true,
  registrationType: "startline", feeStructure: "athlete", registrationUrl: "",
  coverImage: null, coverImageUrl: "", coverPosition: "50% 50%",
  informationPdfs: [],
  photos: [], photoUrls: [],
  contactShow: NO_CONTACT_OVERRIDE,
};

export const inputCls    = "w-full bg-dark-light border border-dark-lighter rounded-md px-4 py-3 font-headline text-[15px] text-light placeholder:text-placeholder focus:border-primary focus:outline-none transition-colors";

export function fmt24to12(t: string): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const h12    = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

export function RichTextEditor({ value, onChange, invalid = false }: { value: string; onChange: (html: string) => void; invalid?: boolean }) {
  const editorRef     = useRef<HTMLDivElement>(null);
  const userHasTyped  = useRef(false);

  useEffect(() => {
    if (editorRef.current && !userHasTyped.current) {
      editorRef.current.innerHTML = sanitizeRichTextClient(value);
    }
  }, [value]);

  const exec = (cmd: string, val?: string) => {
    document.execCommand(cmd, false, val ?? undefined);
    editorRef.current?.focus();
  };

  const toolbarBtn = "w-8 h-8 rounded flex items-center justify-center text-light hover:bg-white/5 hover:text-light transition-colors font-headline font-bold text-[13px]";

  return (
    <div className={`border rounded-md overflow-hidden focus-within:border-primary transition-colors ${invalid ? "border-orange-400/50" : "border-dark-lighter"}`}>
      <div className="flex items-center gap-1 px-3 py-2 border-b border-dark-lighter bg-white/[0.02] flex-wrap">
        <button type="button" title="Bold (Ctrl+B)"      onClick={() => exec("bold")}      className={toolbarBtn}><Bold      className="w-3.5 h-3.5" /></button>
        <button type="button" title="Italic (Ctrl+I)"    onClick={() => exec("italic")}    className={toolbarBtn}><Italic    className="w-3.5 h-3.5" /></button>
        <button type="button" title="Underline (Ctrl+U)" onClick={() => exec("underline")} className={toolbarBtn}><Underline className="w-3.5 h-3.5" /></button>
        <div className="w-px h-5 bg-dark-lighter mx-1" />
        <button type="button" title="Bullet list" onClick={() => exec("insertUnorderedList")} className={`${toolbarBtn} text-[11px]`}>• List</button>
      </div>
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Event description"
        onInput={() => {
          userHasTyped.current = true;
          if (editorRef.current) onChange(editorRef.current.innerHTML);
        }}
        onKeyDown={e => {
          if (e.ctrlKey || e.metaKey) {
            if (e.key === "b") { e.preventDefault(); exec("bold"); }
            if (e.key === "i") { e.preventDefault(); exec("italic"); }
            if (e.key === "u") { e.preventDefault(); exec("underline"); }
          }
        }}
        data-placeholder="Tell athletes what makes this event unmissable: course details, atmosphere, divisions, what to bring…"
        className="min-h-[220px] px-4 py-3 font-headline text-[14px] text-light focus:outline-none prose prose-sm max-w-none
          [&_h3]:font-headline [&_h3]:font-black [&_h3]:text-[16px] [&_h3]:text-light [&_h3]:mt-3 [&_h3]:mb-1
          [&_h4]:font-headline [&_h4]:font-bold [&_h4]:text-[14px] [&_h4]:text-light [&_h4]:mt-2 [&_h4]:mb-1
          [&_p]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:mb-2 [&_li]:mb-0.5
          empty:before:content-[attr(data-placeholder)] empty:before:text-placeholder empty:before:pointer-events-none"
      />
    </div>
  );
}

export const DISCIPLINES: { v: Discipline; l: string; d: string }[] = [
  { v: "running",   l: "Running",   d: "5km · 10km · Half · Marathon" },
  { v: "run_club",  l: "Run Club",  d: "Group runs & club sessions"   },
  { v: "functional_fitness", l: "Functional Fitness", d: "Hybrid racing & fitness comps" },
  { v: "other",     l: "Other",     d: "Another discipline"           },
];

export const DISCIPLINE_CATS: Partial<Record<Discipline, string[]>> = {
  running:  ["5K", "10K", "Half Marathon", "Marathon", "Ultra"],
};

export const INTENSITY_LEVELS: { v: Intensity; l: string; d: string }[] = [
  { v: "low",      l: "Low",      d: "Beginner / fun runs"      },
  { v: "moderate", l: "Moderate", d: "Intermediate fitness"     },
  { v: "high",     l: "High",     d: "Competitive & challenging" },
  { v: "extreme",  l: "Extreme",  d: "Elite / pro level"        },
];

export const stripHtml = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&[^;\s]+;/g, " ").replace(/\s+/g, " ").trim();

export type OrganisationRefund = { tiers: RefundTier[]; notes: string } | null;
