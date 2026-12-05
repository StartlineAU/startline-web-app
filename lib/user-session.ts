import prisma from "@/lib/prisma";

const BYPASS_SUB_PREFIX = "dev-bypass-";

type ResolvedUser = { id: string; email: string; name: string | null };

export type SessionIdentity = {
  sub: string;
  email?: string | null;
  emailTrusted?: boolean;
  name?: string;
};

export async function resolveUserRow(identity: SessionIdentity): Promise<ResolvedUser | null> {
  const { sub, name } = identity;
  const select = { id: true, email: true, name: true, isBanned: true } as const;

  const bySub = await prisma.user.findUnique({ where: { cognitoSub: sub }, select });
  if (bySub) return bySub.isBanned ? null : withoutBan(bySub);

  const email = identity.email ?? "";
  const isBypass = sub.startsWith(BYPASS_SUB_PREFIX);

  if (!email) {
    return prisma.user.create({
      data: { cognitoSub: sub, email: sub, name },
      select: { id: true, email: true, name: true },
    });
  }

  if (!identity.emailTrusted && !isBypass) return null;

  const byEmail = await prisma.user.findUnique({
    where: { email },
    select: { id: true, cognitoSub: true, isBanned: true },
  });

  if (byEmail?.isBanned) return null;
  const claimed = byEmail?.cognitoSub;
  if (byEmail && claimed && claimed !== sub && !isBypass) return null;

  if (isBypass) {
    return prisma.user.upsert({
      where: { email },
      update: { cognitoSub: sub },
      create: { cognitoSub: sub, email, name },
      select: { id: true, email: true, name: true },
    });
  }

  return claimEmail(sub, email, name);
}

async function claimEmail(
  sub: string,
  email: string,
  name: string | undefined,
): Promise<ResolvedUser | null> {
  const claimed = await prisma.user.updateMany({
    where: {
      email,
      isBanned: false,
      OR: [{ cognitoSub: null }, { cognitoSub: sub }],
    },
    data: { cognitoSub: sub },
  });
  if (claimed.count === 1) return readClaimed(email, sub);

  try {
    return await prisma.user.create({
      data: { cognitoSub: sub, email, name },
      select: { id: true, email: true, name: true },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }

  const again = await prisma.user.updateMany({
    where: {
      email,
      isBanned: false,
      OR: [{ cognitoSub: null }, { cognitoSub: sub }],
    },
    data: { cognitoSub: sub },
  });
  if (again.count !== 1) return null;
  return readClaimed(email, sub);
}

async function readClaimed(email: string, sub: string): Promise<ResolvedUser | null> {
  const row = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, name: true, isBanned: true, cognitoSub: true },
  });
  if (!row || row.isBanned || row.cognitoSub !== sub) return null;
  return withoutBan(row);
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

function withoutBan(user: ResolvedUser & { isBanned: boolean }): ResolvedUser {
  return { id: user.id, email: user.email, name: user.name };
}
