import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { z } from "zod";
import { resolvePlace } from "@/lib/geocode";
import { rateLimitPaid } from "@/lib/rate-limit";
import { haversineDistance } from "@/lib/distance";
import { getEventCoords } from "@/lib/australia-coords";
import { publicDiscoveryWhere } from "@/lib/event-lifecycle";

export const dynamic = "force-dynamic";

const MAX_RESULTS = 8;
const NEARBY_RADIUS_KM = 250;

const suburbQuery = z.object({
  q: z.string().trim().min(2).max(100),
  type: z.string().trim().max(40).optional(),
  division: z.string().trim().max(60).optional(),
});

export interface SuburbSuggestion {
  city: string;
  state: string;
  eventCount: number;
  venue?: string;
  distanceKm?: number;
}

interface SuburbRow {
  city: string;
  state: string;
  count: number;
  lat: number | null;
  lng: number | null;
  venues: Map<string, number>;
}

async function loadEventSuburbs(filter: { type?: string; division?: string }): Promise<SuburbRow[]> {
  const events = await prisma.event.findMany({
    where: {
      ...publicDiscoveryWhere(),
      ...(filter.type ? { discipline: filter.type } : {}),
    },
    select: { city: true, state: true, venue: true, categories: true, latitude: true, longitude: true },
  });

  const byKey = new Map<string, SuburbRow>();
  for (const e of events) {
    if (!e.city) continue;
    if (filter.division) {
      const divisions = Array.isArray(e.categories) ? e.categories : [];
      if (!divisions.some((d) => typeof d === "string" && d === filter.division)) continue;
    }
    const key = `${e.city.toLowerCase()}|${e.state}`;
    const existing = byKey.get(key);
    const row = existing ?? {
      city: e.city, state: e.state, count: 0,
      lat: e.latitude, lng: e.longitude,
      venues: new Map<string, number>(),
    };
    row.count += 1;
    if (row.lat == null && e.latitude != null) {
      row.lat = e.latitude;
      row.lng = e.longitude;
    }
    if (e.venue?.trim()) row.venues.set(e.venue, (row.venues.get(e.venue) ?? 0) + 1);
    if (!existing) byKey.set(key, row);
  }
  return [...byKey.values()];
}

function coordsFor(row: SuburbRow): [number, number] {
  if (row.lat != null && row.lng != null) return [row.lat, row.lng];
  return getEventCoords(row.city, row.state);
}

export async function GET(req: NextRequest) {
  const parsed = suburbQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json({ results: [], nearby: false });
  }

  const q = parsed.data.q.toLowerCase();
  const suburbs = await loadEventSuburbs({
    type: parsed.data.type,
    division: parsed.data.division,
  });

  const named = suburbs
    .filter((s) => s.city.toLowerCase().includes(q))
    .sort((a, b) =>
      Number(b.city.toLowerCase().startsWith(q)) - Number(a.city.toLowerCase().startsWith(q)) ||
      b.count - a.count ||
      a.city.localeCompare(b.city));

  const venueMatches = suburbs
    .flatMap((s) =>
      [...s.venues]
        .filter(([venue]) => venue.toLowerCase().includes(q))
        .map(([venue, count]) => ({ suburb: s, venue, count })))
    .sort((a, b) =>
      Number(b.venue.toLowerCase().startsWith(q)) - Number(a.venue.toLowerCase().startsWith(q)) ||
      b.count - a.count ||
      a.venue.localeCompare(b.venue));

  if (named.length > 0 || venueMatches.length > 0) {
    const results: SuburbSuggestion[] = [
      ...named.map(({ city, state, count }) => ({ city, state, eventCount: count })),
      ...venueMatches
        .filter(({ suburb }) => !named.some((n) => n.city === suburb.city && n.state === suburb.state))
        .map(({ suburb, venue, count }) => ({
          city: suburb.city, state: suburb.state, venue, eventCount: count,
        })),
    ];

    return NextResponse.json({ nearby: false, results: results.slice(0, MAX_RESULTS) });
  }

  const blocked = await rateLimitPaid(req, {
    prefix: "event-suburb-geocode",
    limit: 20,
    windowSeconds: 60,
  });
  if (blocked) return blocked;

  const { result: place, choices } = await resolvePlace(parsed.data.q);
  if (choices.length > 0) {
    return NextResponse.json({ results: [], nearby: false, choices });
  }
  if (!place || place.latitude == null || place.longitude == null) {
    return NextResponse.json({ results: [], nearby: false });
  }

  const nearby = suburbs
    .map((s) => {
      const [lat, lng] = coordsFor(s);
      return { ...s, distanceKm: haversineDistance(place.latitude!, place.longitude!, lat, lng) };
    })
    .filter((s) => s.distanceKm <= NEARBY_RADIUS_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, MAX_RESULTS);

  return NextResponse.json({
    nearby: true,
    searched: place.city || parsed.data.q,
    results: nearby.map(({ city, state, count, distanceKm }): SuburbSuggestion => ({
      city, state, eventCount: count, distanceKm: Math.round(distanceKm),
    })),
  });
}
