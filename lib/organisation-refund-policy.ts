import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { parseTiers, type RefundTier } from "@/lib/refund-policy";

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

export function newEventRefundPolicy(
  organisation: { refundTiers: unknown; refundPolicy: string | null } | null,
  requested: { refundFollowsOrg?: boolean; refundTiers?: RefundTier[] | null; refundPolicy?: string | null },
): { refundFollowsOrg: boolean; refundTiers: Prisma.InputJsonValue; refundPolicy: string | null } {
  if (requested.refundFollowsOrg === false) {
    return {
      refundFollowsOrg: false,
      refundTiers: (requested.refundTiers ?? []) as unknown as Prisma.InputJsonValue,
      refundPolicy: requested.refundPolicy ?? null,
    };
  }
  return {
    refundFollowsOrg: true,
    refundTiers: (organisation?.refundTiers ?? requested.refundTiers ?? []) as Prisma.InputJsonValue,
    refundPolicy: organisation?.refundPolicy ?? requested.refundPolicy ?? null,
  };
}

export interface EventRefundPolicyWrite {
  refundTiers: unknown;
  refundPolicy: string | null | undefined;
  refundFollowsOrg: boolean | undefined;
  refundTiersChanged: boolean;
}

export async function resolveEventRefundPolicy(input: {
  organiserId: string;
  existing: { refundFollowsOrg?: boolean | null; refundTiers: unknown };
  requested: {
    refundFollowsOrg?: boolean;
    refundTiers?: RefundTier[] | null;
    refundPolicy?: string | null;
  };
}): Promise<EventRefundPolicyWrite> {
  const { existing, requested } = input;
  let refundTiers: unknown = undefined;
  let refundPolicy: string | null | undefined = undefined;
  let refundFollowsOrg: boolean | undefined = undefined;

  if (requested.refundFollowsOrg === true) {
    const org = await prisma.organiser.findUnique({
      where: { id: input.organiserId },
      select: { refundTiers: true, refundPolicy: true },
    });
    refundFollowsOrg = true;
    if (org?.refundTiers != null) {
      refundTiers = parseTiers(org.refundTiers);
      refundPolicy = org.refundPolicy ?? null;
    }
  } else if (requested.refundFollowsOrg === false) {
    refundFollowsOrg = false;
    refundTiers = requested.refundTiers ?? undefined;
    refundPolicy = requested.refundPolicy ?? undefined;
  } else if (!existing.refundFollowsOrg) {
    refundTiers = requested.refundTiers ?? undefined;
    refundPolicy = requested.refundPolicy ?? undefined;
  }

  const refundTiersChanged =
    refundTiers !== undefined &&
    JSON.stringify(parseTiers(refundTiers)) !== JSON.stringify(parseTiers(existing.refundTiers));

  return { refundTiers, refundPolicy, refundFollowsOrg, refundTiersChanged };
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
