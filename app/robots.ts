import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { portalsAreSplit } from "@/lib/portal-domains";

const SITE = "https://www.startlineau.com";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const host = (await headers()).get("host");

  if (portalsAreSplit(host)) {
    return {
      rules: {
        userAgent: "*",
        allow: ["/", "/events", "/events/", "/about", "/contact"],
        disallow: [
          "/organiser",
          "/organiser/",
          "/admin",
          "/admin/",
          "/api/",
          "/_next/",
        ],
      },
      sitemap: `${SITE}/sitemap.xml`,
    };
  }

  return { rules: { userAgent: "*", disallow: "/" } };
}
