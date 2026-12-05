import prisma from "@/lib/prisma";
import { slugify } from "@/lib/slugify";

export { slugify };

export async function uniqueSlug(title: string, excludeId?: string): Promise<string> {
  const base = slugify(title);
  const existing = await prisma.event.findMany({
    where: {
      OR: [{ slug: base }, { slug: { startsWith: `${base}-` } }],
      ...(excludeId ? { NOT: { id: excludeId } } : {}),
    },
    select: { slug: true },
  });
  const taken = new Set(existing.map((e) => e.slug!));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function isSlugConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { code, meta } = err as { code?: unknown; meta?: { target?: unknown } };
  if (code !== "P2002") return false;
  const target = meta?.target;
  if (target === undefined) return true;
  const fields = Array.isArray(target) ? target : [target];
  return fields.some((f) => typeof f === "string" && f.includes("slug"));
}

export async function withUniqueSlug<T>(
  title: string,
  write: (slug: string) => Promise<T>,
  { excludeId, attempts = 3 }: { excludeId?: string; attempts?: number } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write(await uniqueSlug(title, excludeId));
    } catch (err) {
      if (attempt >= attempts || !isSlugConflict(err)) throw err;
    }
  }
}
