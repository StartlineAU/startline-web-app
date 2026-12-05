
const HANDLE = /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/;

const NOT_ACCOUNTS = new Set([
  "p", "reel", "reels", "tv", "explore", "accounts", "direct", "about", "legal", "developer", "web", "s",
]);

export type InstagramParse =
  | { ok: true; handle: string | null }
  | { ok: false };

export function normaliseInstagramHandle(input: string | null | undefined): InstagramParse {
  let value = (input ?? "").trim();
  if (!value) return { ok: true, handle: null };

  const url = value.match(/^(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)(?:\/(.*))?$/i);
  if (url) {
    const segments = (url[1] ?? "").split(/[?#]/)[0].split("/").filter(Boolean);
    const first = (segments[0] ?? "").toLowerCase();
    if (first === "stories") value = segments[1] ?? "";
    else if (NOT_ACCOUNTS.has(first)) return { ok: false };
    else value = segments[0] ?? "";
  }
  value = value.replace(/^@/, "").toLowerCase();

  return HANDLE.test(value) ? { ok: true, handle: value } : { ok: false };
}

export function instagramUrl(handle: string): string {
  return `https://www.instagram.com/${handle}/`;
}
