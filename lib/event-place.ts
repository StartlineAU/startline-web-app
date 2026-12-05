
const clean = (value: string | null | undefined) => value?.trim() || "";

export function formatEventPlace(place: {
  venue?: string | null;
  city?: string | null;
  state?: string | null;
}): string {
  const area = [clean(place.city), clean(place.state).toUpperCase()].filter(Boolean).join(" ");
  return [clean(place.venue), area].filter(Boolean).join(", ");
}

export function formatEventArea(city: string | null | undefined, state: string | null | undefined): string {
  return [clean(city), clean(state)].filter(Boolean).join(", ");
}
