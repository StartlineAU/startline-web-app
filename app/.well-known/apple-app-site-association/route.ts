import { NextResponse } from "next/server";
import { appleAppSiteAssociation } from "@/lib/mobile-app";

export const dynamic = "force-static";

export function GET() {
  const body = appleAppSiteAssociation();
  if (!body) return new NextResponse(null, { status: 404 });
  return NextResponse.json(body, {
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}
