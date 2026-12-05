const MAX_SLUG_LENGTH = 80;

export function slugify(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  let start = 0;
  while (start < slug.length && slug[start] === "-") start++;

  let end = Math.min(slug.length, start + MAX_SLUG_LENGTH);
  while (end > start && slug[end - 1] === "-") end--;

  return slug.slice(start, end) || "event";
}
