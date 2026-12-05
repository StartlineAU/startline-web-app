import prisma from "@/lib/prisma";
import { sendOrganiserClaimEmail } from "@/lib/email";
import { newInviteToken, normaliseInviteEmail } from "@/lib/organiser-invites";
import { organiserUrl } from "@/lib/portal-domains";

export const CLAIM_INVITE_TTL_DAYS = 14;

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export function claimInviteExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + CLAIM_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
}

export function setupEmailConflict(
  existing: { pendingClaim: boolean } | null,
): "none" | "claim" | "taken" {
  if (!existing) return "none";
  return existing.pendingClaim ? "claim" : "taken";
}

export async function issueClaimInvite(input: {
  organiserId: string;
  organisationName: string | null;
  email: string;
}): Promise<{ invite: { id: string; email: string; createdAt: Date; expiresAt: Date }; inviteUrl: string }> {
  const email = normaliseInviteEmail(input.email);
  const { token, tokenHash } = newInviteToken();

  const invite = await prisma.$transaction(async (tx) => {
    await tx.organiserInvite.deleteMany({
      where: { organiserId: input.organiserId, role: "OWNER", acceptedAt: null },
    });
    return tx.organiserInvite.create({
      data: {
        organiserId: input.organiserId,
        email,
        tokenHash,
        role: "OWNER",
        invitedById: null,
        expiresAt: claimInviteExpiry(),
      },
      select: { id: true, email: true, createdAt: true, expiresAt: true },
    });
  });

  const inviteUrl = organiserUrl(`/organiser/invite?token=${encodeURIComponent(token)}`, SITE);
  await sendOrganiserClaimEmail(email, {
    organisationName: input.organisationName || "Your organisation",
    inviteUrl,
    expiresInDays: CLAIM_INVITE_TTL_DAYS,
  }).catch((err: unknown) => console.error("Organiser claim email failed:", err));

  return { invite, inviteUrl };
}
