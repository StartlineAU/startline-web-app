import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { geocodePlace } from "@/lib/geocode";
import { rateLimitPaid } from "@/lib/rate-limit";

const geocodeQuery = z.object({ q: z.string().trim().max(300).catch("") });

export async function GET(req: NextRequest) {
  const { q } = geocodeQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q) return NextResponse.json({ result: null });

  const blocked = await rateLimitPaid(req, {
    prefix: "places-geocode",
    limit: 30,
    windowSeconds: 60,
  });
  if (blocked) return blocked;

  const result = await geocodePlace(q);
  return NextResponse.json({ result });
}
