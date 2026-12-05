import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { parseTiers, type RefundTier } from "@/lib/refund-policy";

/**
 * Save the organisation's change-of-mind policy and apply it to every listing
 * that follows it (`Event.refundFollowsOrg`). A listing with its own policy is
 * left alone. Entries that have not yet had a policy frozen keep the tiers the
 * event showed before this save, so a later change does not rewrite what they
 * paid against.
 */
export async function saveOrganisationRefundPolicy(
  organiserId: string,
  refundTiers: RefundTier[],
  refundPolicy: string | null,
) {
  await prisma.$transaction(async (tx) => {
    // Freeze every listing's current tiers onto its unfrozen entries in one
    // statement. This used to be one update per event, so an organisation with
    // many listings paid a round trip for each inside the transaction.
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

/**
 * The refund policy a new event starts with, for the organiser and admin
 * create routes alike: the organisation's, unless the payload sets one for this
 * event (`refundFollowsOrg: false`). An organisation that never saved a policy
 * has none to give, so a following event takes what the editor sent (the
 * default it shows) until one is saved. Nothing has been sold yet, so there is
 * nothing to freeze.
 */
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
  /** Undefined leaves the event's tiers alone. */
  refundTiers: unknown;
  refundPolicy: string | null | undefined;
  refundFollowsOrg: boolean | undefined;
  /**
   * The tiers really change. The caller must freeze the event's current tiers
   * onto its entries (freezeEventRefundTiers) in the same transaction as the
   * write, so entries already sold keep the policy they were sold under.
   */
  refundTiersChanged: boolean;
}

/**
 * The refund policy an edit of an existing event writes, for the organiser and
 * admin edit routes alike, so they cannot drift apart again.
 *
 * Following the organisation takes its policy and keeps the event on it. An
 * event of its own keeps whatever was sent. A payload that does not say leaves
 * a following event on the organisation's policy: overwriting it here would be
 * undone by the next organisation save anyway.
 */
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
    // An organisation that never saved a policy has none to give: the event
    // keeps what it shows (the default it was created with) until one is saved.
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

/**
 * Freeze an event's current tiers onto every entry that has none yet, before
 * the event's own policy changes. Each entry keeps the policy it was sold under
 * (terms 3.4, 5.6), which is why an event's policy may be made stricter at any
 * time: only athletes who enter after the change, and see it first, get it.
 */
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
