"use client";

import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

export function usePortalHost(): string {
  return useSyncExternalStore(
    noopSubscribe,
    () => window.location.host,
    () => "",
  );
}
