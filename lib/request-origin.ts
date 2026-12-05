const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const PORTAL_ORIGINS = [
  "https://startlineau.com",
  "https://www.startlineau.com",
  "https://organiser.startlineau.com",
  "https://admin.startlineau.com",
];

const NATIVE_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost"];

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function crossSiteWriteBlocked(req: {
  method: string;
  pathname: string;
  host: string;
  origin: string | null;
  authorization: string | null;
  protocol?: string;
}): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return false;
  if (!req.pathname.startsWith("/api/")) return false;
  if (!req.origin) return false;
  if (req.authorization && /^Bearer\s+/i.test(req.authorization)) return false;

  const allowed = new Set<string>([
    ...PORTAL_ORIGINS,
    ...NATIVE_ORIGINS,
    `https://${req.host}`,
    ...(req.protocol === "http:" ? [`http://${req.host}`] : []),
  ]);
  const site = originOf(process.env.NEXT_PUBLIC_SITE_URL);
  if (site) allowed.add(site);

  return !allowed.has(req.origin);
}
