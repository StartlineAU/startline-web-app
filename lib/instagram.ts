/**
 * An organisation's Instagram account, stored as the bare handle: no `@`, no
 * URL. Organisers paste all sorts (`@apex`, `instagram.com/apex`, a share link
 * with `?igsh=`), so everything goes through `normaliseInstagramHandle` before
 * it is saved, and `instagramUrl` builds the link back from the handle.
 */

/** Instagram's own rule: letters, digits, dots and underscores, at most 30. */
const HANDLE = /^[a-z0-9._]{1,30}$/;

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
    // The first path segment is the account; anything after it (a trailing
    // slash, a share query) is dropped.
    value = (url[1] ?? "").split(/[/?#]/)[0];
  }
  value = value.replace(/^@/, "").toLowerCase();

  return HANDLE.test(value) ? { ok: true, handle: value } : { ok: false };
}

export function instagramUrl(handle: string): string {
  return `https://www.instagram.com/${handle}/`;
}
