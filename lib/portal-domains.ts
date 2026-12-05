
export const USER_DOMAIN = "startlineau.com";
export const ORGANISER_DOMAIN = `organiser.${USER_DOMAIN}`;
export const ADMIN_DOMAIN = `admin.${USER_DOMAIN}`;

export function normaliseHost(host: string | null | undefined): string {
  return (host ?? "").toLowerCase().replace(/:\d+$/, "");
}

export function portalsAreSplit(host: string | null | undefined): boolean {
  const h = normaliseHost(host);
  return (
    h === USER_DOMAIN ||
    h === `www.${USER_DOMAIN}` ||
    h === ORGANISER_DOMAIN ||
    h === ADMIN_DOMAIN
  );
}

export function customerHref(path: string, host: string | null | undefined): string {
  return portalsAreSplit(host) ? `https://${USER_DOMAIN}${path}` : path;
}

export function organiserHref(path: string, host: string | null | undefined): string {
  return portalsAreSplit(host) ? `https://${ORGANISER_DOMAIN}${path}` : path;
}

export function adminHref(path: string, host: string | null | undefined): string {
  return portalsAreSplit(host) ? `https://${ADMIN_DOMAIN}${path}` : path;
}

function portalUrl(
  toHref: (path: string, host: string) => string,
  path: string,
  siteUrl: string,
): string {
  const origin = siteUrl.replace(/\/+$/, "");
  let host = "";
  try {
    host = new URL(origin).host;
  } catch {
  }
  const href = toHref(path, host);
  return href.startsWith("/") ? `${origin}${href}` : href;
}

export function organiserUrl(path: string, siteUrl: string): string {
  return portalUrl(organiserHref, path, siteUrl);
}

export function adminUrl(path: string, siteUrl: string): string {
  return portalUrl(adminHref, path, siteUrl);
}

export function authCookieDomain(host: string | null | undefined): string | undefined {
  const h = normaliseHost(host);
  return h === USER_DOMAIN || h.endsWith(`.${USER_DOMAIN}`) ? `.${USER_DOMAIN}` : undefined;
}
