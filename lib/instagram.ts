/**
 * An organisation's Instagram account, stored as the bare handle: no `@`, no
 * URL. Organisers paste all sorts (`@apex`, `instagram.com/apex`, a share link
 * with `?igsh=`), so everything goes through `normaliseInstagramHandle` before
 * it is saved, and `instagramUrl` builds the link back from the handle.
 */

/**
 * Instagram's own rule: letters, digits, dots and underscores, at most 30,
 * with no dot at either end and never two in a row.
 */
const HANDLE = /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/;

/**
 * First path segments that are Instagram pages, not accounts. A pasted post or
 * reel link would otherwise save `p` or `reel` as the handle and send athletes
 * somewhere that is not the organiser. Stories carry the account next, so that
 * one is read through instead.
 */
const NOT_ACCOUNTS = new Set([
  "p", "reel", "reels", "tv", "explore", "accounts", "direct", "about", "legal", "developer", "web", "s",
]);

export type InstagramParse =
  | { ok: true; handle: string | null }
  | { ok: false };

/**
 * The handle in whatever the organiser typed. `handle: null` means the field
 * was left empty, which clears it. Not ok means it is not a handle at all.
 */
export function normaliseInstagramHandle(input: string | null | undefined): InstagramParse {
  let value = (input ?? "").trim();
  if (!value) return { ok: true, handle: null };

  const url = value.match(/^(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)(?:\/(.*))?$/i);
  if (url) {
    // The first path segment is the account (the second, for a story);
    // anything after it, and any share query, is dropped.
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
