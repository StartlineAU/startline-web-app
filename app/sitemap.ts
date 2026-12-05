import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import prisma from "@/lib/prisma";
import { portalsAreSplit } from "@/lib/portal-domains";
import { publicDiscoveryWhere } from "@/lib/event-lifecycle";
import { publicSiteMode } from "@/lib/site-mode";

const SITE = "https://www.startlineau.com";

const WAITLIST_PATHS = ["/", "/terms", "/privacy", "/cookies"];

const LIVE_PATHS = ["/", "/events", "/about", "/contact", "/faq", "/terms", "/privacy", "/cookies"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const host = (await headers()).get("host");
  if (!portalsAreSplit(host)) return [];

  if (publicSiteMode() !== "live") {
    return WAITLIST_PATHS.map((path) => ({ url: `${SITE}${path}` }));
  }

  const pages: MetadataRoute.Sitemap = LIVE_PATHS.map((path) => ({ url: `${SITE}${path}` }));

  try {
    const events = await prisma.event.findMany({
      where: publicDiscoveryWhere(),
      orderBy: { eventDate: "asc" },
      select: { id: true, slug: true, updatedAt: true },
    });
    for (const event of events) {
      pages.push({ url: `${SITE}/events/${event.slug ?? event.id}`, lastModified: event.updatedAt });
    }
  } catch (err) {
    console.error("sitemap: could not load events", err);
  }

  return pages;
}
