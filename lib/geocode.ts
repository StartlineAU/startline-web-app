import {
  AutocompleteCommand,
  GeoPlacesClient,
  GeocodeCommand,
  type AutocompleteResultItem,
  type GeocodeResultItem,
} from "@aws-sdk/client-geo-places";
import { tidyPlaceLabel } from "@/lib/place-label";

const client = new GeoPlacesClient({ region: "ap-southeast-2" });

export interface GeocodeResult {
  label: string;
  city: string;
  district: string;
  stateCode: string;
  stateName: string;
  postalCode: string;
  country: string;
  latitude: number | null;
  longitude: number | null;
}

export interface PlaceChoice {
  label: string;
  city: string;
  stateCode: string;
  stateName: string;
}

export interface ResolvedPlace {
  result: GeocodeResult | null;
  choices: PlaceChoice[];
}

const AREA_PLACE_TYPES = new Set(["Locality", "District"]);

const STATE_NAMES: Record<string, string> = {
  nsw: "New South Wales",
  vic: "Victoria",
  qld: "Queensland",
  wa: "Western Australia",
  sa: "South Australia",
  tas: "Tasmania",
  act: "Australian Capital Territory",
  nt: "Northern Territory",
};

const STATE_IN_TEXT = /\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/i;

type GeocodeItem = (GeocodeResultItem | AutocompleteResultItem) & { Position?: number[] };

function stateCodeFor(item: GeocodeItem): string {
  const structured = (item.Address?.Region?.Code ?? "").toLowerCase();
  if (structured) return structured;
  const match = (item.Address?.Label ?? item.Title ?? "").match(STATE_IN_TEXT);
  return match?.[1]?.toLowerCase() ?? "";
}

function toGeocodeResult(item: GeocodeItem): GeocodeResult {
  const stateCode = stateCodeFor(item);
  return {
    label: tidyPlaceLabel(item.Address?.Label ?? ""),
    city: item.Address?.Locality ?? item.Address?.District ?? "",
    district: item.Address?.District ?? "",
    stateCode,
    stateName: item.Address?.Region?.Name ?? STATE_NAMES[stateCode] ?? "",
    postalCode: item.Address?.PostalCode ?? "",
    country: tidyPlaceLabel(item.Address?.Country?.Name ?? ""),
    latitude: item.Position?.[1] ?? null,
    longitude: item.Position?.[0] ?? null,
  };
}

function toPlaceChoice(item: GeocodeItem): PlaceChoice | null {
  const label = tidyPlaceLabel(item.Address?.Label ?? "");
  const stateCode = stateCodeFor(item);
  if (!label || !stateCode) return null;
  return {
    label,
    city: item.Address?.Locality ?? item.Address?.District ?? "",
    stateCode,
    stateName: item.Address?.Region?.Name ?? STATE_NAMES[stateCode] ?? "",
  };
}

export async function resolvePlace(q: string): Promise<ResolvedPlace> {
  const query = q.trim();
  if (!query) return { result: null, choices: [] };

  try {
    const res = await client.send(new GeocodeCommand({
      QueryText: query,
      MaxResults: 6,
      Filter: { IncludeCountries: ["AUS"] },
    }));
    const results = (res.ResultItems ?? []).map(toGeocodeResult);
    const areas = (res.ResultItems ?? [])
      .filter((item) => AREA_PLACE_TYPES.has(item.PlaceType ?? ""))
      .map(toPlaceChoice)
      .filter((choice): choice is PlaceChoice => choice !== null);

    if (areas.length < 2) {
      return { result: results[0] ?? null, choices: [] };
    }

    let autocompleteAreas: PlaceChoice[] = [];
    try {
      const auto = await client.send(new AutocompleteCommand({
        QueryText: query,
        MaxResults: 10,
        Filter: { IncludeCountries: ["AUS"] },
      }));
      autocompleteAreas = (auto.ResultItems ?? [])
        .filter((item) => AREA_PLACE_TYPES.has(item.PlaceType ?? ""))
        .map(toPlaceChoice)
        .filter((choice): choice is PlaceChoice => choice !== null);
    } catch (err) {
      console.error("[places/resolve] AWS autocomplete fallback failed:", err);
    }

    const byState = new Map<string, PlaceChoice>();
    for (const choice of [...autocompleteAreas, ...areas]) {
      if (!byState.has(choice.stateCode)) byState.set(choice.stateCode, choice);
    }

    const choices = [...byState.values()].slice(0, 8);
    return choices.length > 1
      ? { result: null, choices }
      : { result: results[0] ?? null, choices: [] };
  } catch (err) {
    console.error("[places/resolve] AWS Location Service lookup failed:", err);
    return { result: null, choices: [] };
  }
}

export async function geocodePlace(q: string): Promise<GeocodeResult | null> {
  const lookup = await geocodeLookup(q);
  return lookup.status === "found" ? lookup.result : null;
}

export type GeocodeLookup =
  | { status: "found"; result: GeocodeResult }
  | { status: "none" }
  | { status: "unavailable" };

export async function geocodeLookup(q: string): Promise<GeocodeLookup> {
  const query = q.trim();
  if (!query) return { status: "none" };

  try {
    const res = await client.send(new GeocodeCommand({
      QueryText: query,
      Filter: { IncludeCountries: ["AUS"] },
    }));
    const item = res.ResultItems?.[0];
    if (!item?.Address) return { status: "none" };

    return { status: "found", result: toGeocodeResult(item) };
  } catch (err) {
    console.error("[geocode] AWS Location Service lookup failed:", err);
    return { status: "unavailable" };
  }
}
