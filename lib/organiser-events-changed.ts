"use client";

import { useEffect, useRef } from "react";

const EVENT_NAME = "startline:organiser-events-changed";

export function announceOrganiserEventsChanged() {
  window.dispatchEvent(new Event(EVENT_NAME));
}

export function useOnOrganiserEventsChanged(callback: () => void) {
  const ref = useRef(callback);
  useEffect(() => { ref.current = callback; });

  useEffect(() => {
    const handler = () => ref.current();
    window.addEventListener(EVENT_NAME, handler);
    return () => window.removeEventListener(EVENT_NAME, handler);
  }, []);
}
