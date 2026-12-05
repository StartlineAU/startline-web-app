import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolvePlace } from "@/lib/geocode";
import { rateLimitPaid } from "@/lib/rate-limit";

const resolveQuery = z.object({ q: z.string().trim().min(2).max(300).catch("") });

export async function GET(req: NextRequest) {
  const { q } = resolveQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q) return NextResponse.json({ result: null, choices: [] });

  const blocked = await rateLimitPaid(req, {
    prefix: "places-resolve",
    limit: 30,
    windowSeconds: 60,
  });
  if (blocked) return blocked;

  return NextResponse.json(await resolvePlace(q));
}
