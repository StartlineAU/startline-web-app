
import { STATE_LABELS } from "@/types";

export interface LocationFields {
  venue?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
}

export type LocationField = "venue" | "address" | "city" | "state";
export type LocationFieldErrors = Partial<Record<LocationField, string>>;

export function tidyLocationText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

const CITY = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’.-]*[\p{L}\p{M}\p{N}.]$|^[\p{L}\p{N}]$/u;
const ADDRESS_CHARS = /^[\p{L}\p{M}\p{N} '’.,\-/#&()]+$/u;
const LETTER = /\p{L}/u;

export function locationFieldErrors(
  fields: LocationFields,
  { required = false }: { required?: boolean } = {},
): LocationFieldErrors {
  const errors: LocationFieldErrors = {};
  const venue = tidyLocationText(fields.venue);
  const address = tidyLocationText(fields.address);
  const city = tidyLocationText(fields.city);
  const state = tidyLocationText(fields.state).toLowerCase();

  if (!address) {
    if (required) errors.address = "Add the street address.";
  } else if (address.length < 5 || address.length > 200 || !ADDRESS_CHARS.test(address) || (address.match(/\p{L}/gu)?.length ?? 0) < 2) {
    errors.address = "Enter a real street address, e.g. 1 Aughtie Dr, Albert Park.";
  }

  if (!city) {
    if (required) errors.city = "Add the city or suburb.";
  } else if (city.length < 2 || city.length > 60 || !CITY.test(city)) {
    errors.city = "Enter a real city or suburb.";
  }

  if (!state) {
    if (required) errors.state = "Choose the state.";
  } else if (!Object.hasOwn(STATE_LABELS, state)) {
    errors.state = "Choose an Australian state or territory.";
  }

  if (venue && (venue.length > 120 || !LETTER.test(venue))) {
    errors.venue = "The venue name needs to be a name, e.g. Albert Park.";
  }

  return errors;
}

export function firstLocationError(fields: LocationFields, options?: { required?: boolean }): string | null {
  const errors = locationFieldErrors(fields, options);
  return errors.address ?? errors.city ?? errors.state ?? errors.venue ?? null;
}
