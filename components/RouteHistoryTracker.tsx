"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const CURRENT = "startline:path";
const PREVIOUS = "startline:previous-path";

export function previousInAppPath(): string | null {
  try {
    return sessionStorage.getItem(PREVIOUS);
  } catch {
    return null;
  }
}

export default function RouteHistoryTracker() {
  const pathname = usePathname();

  useEffect(() => {
    try {
      const current = sessionStorage.getItem(CURRENT);
      if (current && current !== pathname) sessionStorage.setItem(PREVIOUS, current);
      sessionStorage.setItem(CURRENT, pathname);
    } catch {
    }
  }, [pathname]);

  return null;
}
