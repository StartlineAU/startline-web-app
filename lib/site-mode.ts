
export type SiteMode = "waitlist" | "live";

export function publicSiteMode(): SiteMode {
  return process.env.PUBLIC_SITE_MODE?.trim().toLowerCase() === "live" ? "live" : "waitlist";
}

const PUBLIC_WHILE_WAITLISTED = new Set([
  "/waitlist",
  "/api/stripe/webhook",
  "/api/stripe/account-events",
  "/api/internal/events/lifecycle",
  "/auth/callback",
  "/auth/onboarding",
  "/auth/link/callback",
  "/auth/recovery",
  "/api/auth/recovery",
  "/refunds",
  "/support",
  "/api/support",
  "/.well-known/apple-app-site-association",
  "/.well-known/assetlinks.json",
  "/robots.txt",
  "/sitemap.xml",
]);

const PUBLIC_PREFIXES = [
  "/api/waitlist",
  "/organiser-setup",
  "/api/organiser/setup",
  "/api/user/sign-in-methods",
  "/checkin",
  "/api/checkin",
  "/mobile/challenge",
];

const ASSET_PREFIXES = ["/_next", "/images", "/favicon"];

export function servesWhileWaitlisted(pathname: string): boolean {
  if (PUBLIC_WHILE_WAITLISTED.has(pathname)) return true;
  if (ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  return PUBLIC_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

const LEGAL_PATHS = new Set(["/terms", "/privacy", "/cookies"]);

export function isLegalPath(pathname: string): boolean {
  return LEGAL_PATHS.has(pathname);
}
