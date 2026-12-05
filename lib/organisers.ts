import prisma from "@/lib/prisma";

/**
 * Public-safe organiser profile — never exposes contact/legal/payment fields.
 * Instagram is the one contact detail here: it is a public account the
 * organisation listed to be shown.
 */
export async function getPublicOrganiser(
  id: string,
  opts?: { requireApproved?: boolean },
) {
  const requireApproved = opts?.requireApproved !== false;
  try {
    const organiser = await prisma.organiser.findUnique({
      where: { id },
      select: {
        id: true,
        orgName: true,
        bio: true,
        instagram: true,
        logoUrl: true,
        logoPosition: true,
        coverImageUrl: true,
        coverPosition: true,
        photos: true,
        verified: true,
        status: true,
        createdAt: true,
      },
    });
    if (!organiser) return null;
    if (requireApproved && organiser.status !== "APPROVED") return null;
    return organiser;
  } catch {
    return null;
  }
}
