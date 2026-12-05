import type { UserEvent } from "@/types";
import { getEventCoords } from "@/lib/australia-coords";

export function eventLngLat(event: UserEvent): { lat: number; lng: number } | null {
  const rawLat = event.latitude as unknown;
  const rawLng = event.longitude as unknown;
  if (rawLat != null && rawLng != null && rawLat !== "" && rawLng !== "") {
    const lat = typeof rawLat === "number" ? rawLat : Number(rawLat);
    const lng = typeof rawLng === "number" ? rawLng : Number(rawLng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }

  if (event.city && event.state) {
    const [lat, lng] = getEventCoords(event.city, event.state);
    return { lat, lng };
  }

  return null;
}

export function hasCoordinates(event: UserEvent): boolean {
  return eventLngLat(event) !== null;
}

export function filterMapEvents(events: UserEvent[]): UserEvent[] {
  return events.filter(hasCoordinates);
}

export function nextMapSelection(previous: string | null, clicked: string): string | null {
  if (!clicked) return null;
  return previous === clicked ? null : clicked;
}
