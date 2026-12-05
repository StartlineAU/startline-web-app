import { geocodeLookup } from "@/lib/geocode";
import { firstLocationError, tidyLocationText, type LocationFields } from "@/lib/event-location";

const sameText = (a: string, b: string) =>
  a.localeCompare(b, "en-AU", { sensitivity: "base" }) === 0;

export async function checkEventLocation(
  fields: LocationFields,
  { submit, saved }: { submit?: boolean; saved?: LocationFields } = {},
): Promise<string | null> {
  const pick = (k: keyof LocationFields) => (fields[k] !== undefined ? fields[k] : saved?.[k]);
  const location = { venue: pick("venue"), address: pick("address"), city: pick("city"), state: pick("state") };
  return submit ? verifyEventLocation(location) : firstLocationError(location);
}

export async function verifyEventLocation(fields: LocationFields): Promise<string | null> {
  const shapeError = firstLocationError(fields, { required: true });
  if (shapeError) return shapeError;

  const address = tidyLocationText(fields.address);
  const city = tidyLocationText(fields.city);
  const state = tidyLocationText(fields.state).toLowerCase();
  const STATE = state.toUpperCase();

  const [cityLookup, addressLookup] = await Promise.all([
    geocodeLookup(`${city}, ${STATE}, Australia`),
    geocodeLookup(`${address}, ${city} ${STATE}`),
  ]);

  if (cityLookup.status === "unavailable" && addressLookup.status === "unavailable") return null;

  const cityResult = cityLookup.status === "found" ? cityLookup.result : null;
  const addressResult = addressLookup.status === "found" ? addressLookup.result : null;
  const addressMiss = `We couldn't find that street address in ${STATE}. Pick it from the suggestions as you type.`;
  const cityMiss = `We couldn't find ${city} in ${STATE}. Check the city and state.`;

  const names = (r: typeof cityResult) =>
    r && r.stateCode === state ? [r.city, r.district].filter(Boolean) : [];
  const cityFound = [...names(cityResult), ...names(addressResult)].some((n) => sameText(n, city));
  if (!cityFound && cityLookup.status !== "unavailable") return cityMiss;
  if (!cityFound && addressLookup.status !== "unavailable") {
    if (!addressResult || addressResult.stateCode !== state) return addressMiss;
    return cityMiss;
  }

  if (addressLookup.status === "unavailable") return null;
  if (!addressResult || addressResult.stateCode !== state) return addressMiss;

  return null;
}
