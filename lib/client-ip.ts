import { NextRequest } from "next/server";
import { hasEdgeProof } from "@/lib/edge-proof";

export function getClientIp(req: NextRequest): string {
  if (hasEdgeProof(req.headers)) {
    const cloudflareIp = req.headers.get("cf-connecting-ip")?.trim();
    if (cloudflareIp) return cloudflareIp;
  }

  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
    const nearest = hops[hops.length - 1];
    if (nearest) return nearest;
  }

  return "unknown";
}
