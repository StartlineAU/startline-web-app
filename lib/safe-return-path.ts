const PLACEHOLDER_ORIGIN = "https://return-path.invalid";

export function safeReturnPath(
  value: unknown,
  { fallback = "/", blockedPrefixes = [] as string[] } = {},
): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;

  let url: URL;
  try {
    url = new URL(value, PLACEHOLDER_ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== PLACEHOLDER_ORIGIN) return fallback;
  if (blockedPrefixes.some((prefix) => url.pathname.startsWith(prefix))) return fallback;
  return url.pathname + url.search + url.hash;
}
