"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";


export type PanelPos = {
  host: HTMLElement;
  left: number;
  top: number;
  width: number;
  up: boolean;
  fixed: boolean;
};

type Options = {
  open: boolean;
  setOpen: (open: boolean) => void;
  minWidth?: number;
  flipAt: number;
};

const GAP = 8;
const EDGE = 16;

function clips(el: HTMLElement): boolean {
  const s = getComputedStyle(el);
  return s.overflowX !== "visible" || s.overflowY !== "visible";
}

function findHost(anchor: HTMLElement): HTMLElement {
  const modal = anchor.closest<HTMLElement>("[role='dialog']");
  if (modal && getComputedStyle(modal).position !== "static") return modal;
  return document.body;
}

function hidden(anchor: HTMLElement, r: DOMRect, host: HTMLElement): boolean {
  if (r.bottom < 0 || r.top > window.innerHeight) return true;
  for (let el = anchor.parentElement; el && el !== host && el !== document.body; el = el.parentElement) {
    if (!clips(el)) continue;
    const c = el.getBoundingClientRect();
    if (r.bottom <= c.top || r.top >= c.bottom) return true;
  }
  return false;
}

export function useAnchoredPanel({ open, setOpen, minWidth = 0, flipAt }: Options) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef  = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<PanelPos | null>(null);

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const host = findHost(anchor);
    const r = anchor.getBoundingClientRect();
    if (hidden(anchor, r, host)) { setOpen(false); return; }

    const vw = window.innerWidth;
    const up = window.innerHeight - r.bottom < flipAt && r.top > flipAt;
    const wanted = minWidth ? Math.max(minWidth, vw < 640 ? r.width : 0) : r.width;
    const width = Math.min(wanted, vw - EDGE * 2);
    const left = Math.min(Math.max(r.left, EDGE), vw - width - EDGE);
    const top = up ? r.top - GAP : r.bottom + GAP;

    if (host === document.body) {
      setPos({ host, left, top, width, up, fixed: true });
      return;
    }
    const h = host.getBoundingClientRect();
    setPos({
      host,
      left: left - h.left - host.clientLeft + host.scrollLeft,
      top: top - h.top - host.clientTop + host.scrollTop,
      width, up, fixed: false,
    });
  }, [flipAt, minWidth, setOpen]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, setOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      anchorRef.current?.querySelector("button")?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, place, setOpen]);

  return { anchorRef, panelRef, pos, place };
}

export function AnchoredPortal({ pos, children }: { pos: PanelPos; children: ReactNode }) {
  return createPortal(
    <div
      style={{
        left: pos.left,
        top: pos.top,
        width: pos.width,
        transform: pos.up ? "translateY(-100%)" : undefined,
      }}
      className={cn("z-[70]", pos.fixed ? "fixed" : "absolute")}
    >
      {children}
    </div>,
    pos.host,
  );
}

export function scrollWithin(el: HTMLElement | null | undefined, block: "center" | "nearest") {
  const list = el?.parentElement;
  if (!el || !list) return;
  const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  if (block === "center") {
    list.scrollTop = top - (list.clientHeight - el.offsetHeight) / 2;
  } else if (top < list.scrollTop) {
    list.scrollTop = top;
  } else if (top + el.offsetHeight > list.scrollTop + list.clientHeight) {
    list.scrollTop = top + el.offsetHeight - list.clientHeight;
  }
}
