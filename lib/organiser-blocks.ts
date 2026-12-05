import type { Prisma, PrismaClient } from "@prisma/client";
import prisma from "@/lib/prisma";


export const BLOCKED_ENTRY_MESSAGE = "You can't enter this event. Contact the organiser.";

type Db = PrismaClient | Prisma.TransactionClient;

export function normalizeBlockEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export interface BlockIdentities {
  userIds?: (string | null | undefined)[];
  emails?: (string | null | undefined)[];
}

export async function findOrganiserBlock(
  organiserId: string,
  identities: BlockIdentities,
  db: Db = prisma,
): Promise<{ id: string; email: string } | null> {
  const userIds = [...new Set((identities.userIds ?? []).filter((id): id is string => Boolean(id)))];
  const emails = new Set((identities.emails ?? []).map(normalizeBlockEmail).filter(Boolean));
  if (userIds.length === 0 && emails.size === 0) return null;

  if (userIds.length > 0) {
    const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { email: true } });
    for (const u of users) {
      const e = normalizeBlockEmail(u.email);
      if (e) emails.add(e);
    }
  }

  const or: Prisma.OrganiserBlockWhereInput[] = [];
  if (userIds.length > 0) or.push({ userId: { in: userIds } });
  if (emails.size > 0) or.push({ email: { in: [...emails] } });

  return db.organiserBlock.findFirst({
    where: { organiserId, OR: or },
    select: { id: true, email: true },
  });
}

export async function isBlockedByOrganiser(
  organiserId: string,
  identities: BlockIdentities,
  db: Db = prisma,
): Promise<boolean> {
  return Boolean(await findOrganiserBlock(organiserId, identities, db));
}

export async function upsertOrganiserBlock(
  input: {
    organiserId: string;
    email: string;
    userId?: string | null;
    name?: string | null;
    note?: string | null;
    createdByEmail: string;
  },
  db: Db = prisma,
) {
  const email = normalizeBlockEmail(input.email);
  if (!email) throw new Error("A block needs an email address.");

  let userId = input.userId ?? null;
  if (!userId) {
    const user = await db.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    userId = user?.id ?? null;
  }

  return db.organiserBlock.upsert({
    where: { organiserId_email: { organiserId: input.organiserId, email } },
    create: {
      organiserId: input.organiserId,
      email,
      userId,
      name: input.name?.trim() || null,
      note: input.note?.trim() || null,
      createdByEmail: input.createdByEmail,
    },
    update: {
      ...(userId ? { userId } : {}),
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    },
  });
}
