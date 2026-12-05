import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { RefundTier } from "@/lib/refund-policy";

export async function saveOrganisationRefundPolicy(
  organiserId: string,
  refundTiers: RefundTier[],
  refundPolicy: string | null,
) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      UPDATE registrations AS r
      SET "soldRefundTiers" = COALESCE(NULLIF(e."refundTiers", 'null'::jsonb), '[]'::jsonb)
      FROM events AS e
      WHERE r."eventId" = e.id
        AND e."organiserId" = ${organiserId}
        AND r."soldRefundTiers" IS NULL
    `;
    await tx.organiser.update({
      where: { id: organiserId },
      data: {
        refundTiers: refundTiers as unknown as Prisma.InputJsonValue,
        refundPolicy,
      },
    });
    await tx.event.updateMany({
      where: { organiserId, refundFollowsOrg: true },
      data: {
        refundTiers: refundTiers as unknown as Prisma.InputJsonValue,
        refundPolicy,
      },
    });
  });
}

export async function freezeEventRefundTiers(
  tx: Prisma.TransactionClient,
  eventId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE registrations AS r
    SET "soldRefundTiers" = COALESCE(NULLIF(e."refundTiers", 'null'::jsonb), '[]'::jsonb)
    FROM events AS e
    WHERE r."eventId" = e.id
      AND e.id = ${eventId}
      AND r."soldRefundTiers" IS NULL
  `;
}
