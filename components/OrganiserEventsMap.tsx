"use client";

import { useCallback, useState } from "react";
import type { UserEvent } from "@/types";
import EventMap from "@/components/EventMap";
import { nextMapSelection } from "@/lib/map-events";

export default function OrganiserEventsMap({ events }: { events: UserEvent[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const handleMarkerClick = useCallback((id: string) => {
    setSelectedId((prev) => nextMapSelection(prev, id));
  }, []);

  return (
    <EventMap
      events={events}
      selectedId={selectedId}
      onMarkerClick={handleMarkerClick}
    />
  );
}
