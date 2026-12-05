import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { lockEventEntries } from "@/lib/event-entry-lock";
import { cancelEventSchedules } from "@/lib/event-scheduler";
import { refundEntryCharge } from "@/lib/issue-entry-refund";
import { entryCancellationOwedCents, entryPaidCents } from "@/lib/stripe-refunds";
import { sendEventCancelledByStartlineEmail, sendEventCancelledEmails } from "@/lib/email";
import {
  ORGANISER_RECIPIENTS_SELECT,
  organiserNotificationRecipients,
} from "@/lib/organiser-notification-recipients";


export type CancelActor = { role: "organiser" | "admin"; id: string };

export class CancelError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = "CancelError";
  }
}

export const CANCELLABLE_EVENT_STATUSES = ["DRAFT", "PENDING", "APPROVED", "IN_PROGRESS"] as const;

export function canCancelEventStatus(status: string): boolean {
  return (CANCELLABLE_EVENT_STATUSES as readonly string[]).includes(status);
}

const HELD_STATUSES = ["CONFIRMED", "REFUND_REQUESTED"] as const;

const CANCEL_REFUND_OPEN = ["PENDING", "FAILED"];

export const CANCEL_REFUND_RETRY_GAP_MS = 15 * 60 * 1000;

export const CANCEL_REFUNDS_PER_RUN = 10;

export interface CancellationSummary {
  refunded: number;
  failed: number;
  released: number;
  refundedCents: number;
  outstanding: number;
}

function dueForRefund(eventId: string | undefined, now: Date, includeRecentFailures: boolean) {
  return {
    ...(eventId ? { eventId } : {}),
    OR: [
      { cancelRefundStatus: "PENDING" },
      includeRecentFailures
        ? { cancelRefundStatus: "FAILED" }
        : {
            cancelRefundStatus: "FAILED",
            OR: [
              { cancelRefundAttemptAt: null },
              { cancelRefundAttemptAt: { lt: new Date(now.getTime() - CANCEL_REFUND_RETRY_GAP_MS) } },
            ],
          },
    ],
  };
}

const owedSelect = {
  id: true,
  status: true,
  amountCents: true,
  platformFeeCents: true,
  feeStructure: true,
  refundAmountCents: true,
  stripePaymentIntentId: true,
  athleteEmail: true,
  userId: true,
} as const;

export async function cancelEvent(opts: {
  eventId: string;
  actor: CancelActor;
  reason: string | null;
}): Promise<CancellationSummary & { alreadyCancelled: boolean }> {
  const event = await prisma.event.findUnique({
    where: { id: opts.eventId },
    select: { id: true, status: true, title: true, eventDate: true, organiserId: true },
  });
  if (!event) throw new CancelError("Event not found.", 404, "NOT_FOUND");

  if (event.status === "CANCELLED") {
    const retry = await processCancellationRefunds(event.id, { includeRecentFailures: true });
    return { ...retry, released: 0, alreadyCancelled: true };
  }
  if (!canCancelEventStatus(event.status)) {
    throw new CancelError(
      event.status === "ARCHIVED"
        ? "A finished event can't be cancelled."
        : "This event can't be cancelled.",
      409,
      "NOT_CANCELLABLE",
    );
  }

  const reason = opts.reason?.trim() || null;

  const owedByEntry = new Map<string, { email: string; userId: string | null; cents: number }>();

  const released = await prisma.$transaction(async (tx) => {
    await lockEventEntries(tx, event.id);

    const flipped = await tx.event.updateMany({
      where: { id: event.id, status: event.status },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancelledById: opts.actor.id,
        cancelledByRole: opts.actor.role,
        cancellationReason: reason,
      },
    });
    if (flipped.count !== 1) {
      throw new CancelError("This event changed a moment ago. Refresh and try again.", 409, "STALE");
    }

    const paidEntries = await tx.registration.findMany({
      where: {
        eventId: event.id,
        stripePaymentIntentId: { not: null },
        status: { in: [...HELD_STATUSES, "REFUNDED"] },
        cancelRefundStatus: null,
      },
      select: owedSelect,
    });
    const owing = paidEntries.filter((e) => entryCancellationOwedCents(e) > 0);
    for (const e of owing) {
      owedByEntry.set(e.id, { email: e.athleteEmail, userId: e.userId, cents: entryCancellationOwedCents(e) });
    }
    if (owing.length > 0) {
      await tx.registration.updateMany({
        where: { id: { in: owing.map((e) => e.id) } },
        data: { cancelRefundStatus: "PENDING", cancelRefundError: null },
      });
    }

    const freeEntries = await tx.registration.findMany({
      where: { eventId: event.id, stripePaymentIntentId: null, status: { in: [...HELD_STATUSES] } },
      select: { id: true, athleteEmail: true, userId: true },
    });
    for (const e of freeEntries) owedByEntry.set(e.id, { email: e.athleteEmail, userId: e.userId, cents: 0 });
    if (freeEntries.length > 0) {
      await tx.registration.updateMany({
        where: { id: { in: freeEntries.map((e) => e.id) } },
        data: { status: "CANCELLED" },
      });
    }

    await tx.supportTicket.updateMany({
      where: { eventId: event.id, requestType: "refund", status: { in: ["OPEN", "APPROVED"] } },
      data: {
        status: "REFUNDED",
        refundType: "FULL",
        adminNote: "Event cancelled. Everything paid is refunded in full, booking fee included.",
      },
    });

    return freeEntries.length;
  });

  await cancelEventSchedules(event.id).catch((err) =>
    console.error("Event schedule cleanup failed:", err),
  );

  const summary = await processCancellationRefunds(event.id);

  await notifyCancellation({
    eventId: event.id,
    eventTitle: event.title,
    eventDate: event.eventDate,
    organiserId: event.organiserId,
    reason,
    cancelledBy: opts.actor.role,
    owed: [...owedByEntry.values()],
  }).catch((err) => console.error("Cancellation notify failed:", err));

  return { ...summary, released, alreadyCancelled: false };
}

export async function processCancellationRefunds(
  eventId: string,
  opts: {
    includeRecentFailures?: boolean;
    limit?: number;
    now?: Date;
  } = {},
): Promise<CancellationSummary> {
  const now = opts.now ?? new Date();
  const entries = await prisma.registration.findMany({
    where: dueForRefund(eventId, now, opts.includeRecentFailures ?? false),
    select: { ...owedSelect, cancelRefundStatus: true },
    orderBy: [{ cancelRefundAttemptAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    take: opts.limit ?? CANCEL_REFUNDS_PER_RUN,
  });

  const summary: CancellationSummary = { refunded: 0, failed: 0, released: 0, refundedCents: 0, outstanding: 0 };

  for (const entry of entries) {
    const owed = entryCancellationOwedCents(entry);
    const paid = entryPaidCents(entry);
    if (owed <= 0 || !entry.stripePaymentIntentId) {
      await prisma.registration.updateMany({
        where: { id: entry.id, cancelRefundStatus: { in: CANCEL_REFUND_OPEN } },
        data: { cancelRefundStatus: "DONE", cancelRefundError: null, cancelRefundAttemptAt: now, status: "REFUNDED" },
      });
      continue;
    }

    try {
      const refundId =
        (await findCancellationRefund(entry.stripePaymentIntentId, entry.id)) ??
        (await refundEntryCharge({
          paymentIntentId: entry.stripePaymentIntentId,
          amountCents: owed,
          idempotencyKey: `event-cancel-refund-${entry.id}`,
          refundApplicationFee: true,
          metadata: { registrationId: entry.id, reason: "event_cancelled" },
        })).id;

      const recorded = await prisma.registration.updateMany({
        where: { id: entry.id, cancelRefundStatus: { in: CANCEL_REFUND_OPEN } },
        data: {
          status: "REFUNDED",
          refundAmountCents: paid,
          cancelRefundStatus: "DONE",
          cancelRefundId: refundId,
          cancelRefundError: null,
          cancelRefundAttemptAt: now,
        },
      });
      if (recorded.count === 1) {
        summary.refunded++;
        summary.refundedCents += owed;
      }
    } catch (err) {
      summary.failed++;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Cancellation refund failed for registration ${entry.id}:`, message);
      await prisma.registration.updateMany({
        where: { id: entry.id, cancelRefundStatus: { in: CANCEL_REFUND_OPEN } },
        data: { cancelRefundStatus: "FAILED", cancelRefundError: message.slice(0, 500), cancelRefundAttemptAt: now },
      });
    }
  }

  summary.outstanding = await prisma.registration.count({
    where: { eventId, cancelRefundStatus: { in: CANCEL_REFUND_OPEN } },
  });
  return summary;
}

async function findCancellationRefund(paymentIntentId: string, registrationId: string): Promise<string | null> {
  const refunds = await getStripe().refunds.list({ payment_intent: paymentIntentId, limit: 100 });
  const match = refunds.data.find(
    (r) =>
      r.metadata?.registrationId === registrationId &&
      r.metadata?.reason === "event_cancelled" &&
      r.status !== "failed" &&
      r.status !== "canceled",
  );
  return match?.id ?? null;
}

export async function eventsOwingCancellationRefunds(limit = 5, now: Date = new Date()): Promise<string[]> {
  const rows = await prisma.registration.findMany({
    where: dueForRefund(undefined, now, false),
    select: { eventId: true },
    distinct: ["eventId"],
    take: limit,
  });
  return rows.map((r) => r.eventId);
}

export function organiserCancellationEffect(owed: { cents: number }[]): string {
  const paid = owed.filter((o) => o.cents > 0).length;
  const free = owed.length - paid;
  if (paid === 0) {
    return free > 0
      ? "Every entry is released. They were free, so there is nothing to refund."
      : "It had no entries, so nothing is refunded.";
  }
  return (
    "Every athlete who paid is refunded everything they paid, booking fee included. " +
    "Their ticket money comes back out of your Stripe balance and Startline returns its booking fee, " +
    "so you are not charged a fee on these sales. Nothing from this event will be paid out." +
    (free > 0 ? " Free entries are released." : "")
  );
}

async function emailOrganiserOfAdminCancel(input: {
  eventId: string;
  eventTitle: string;
  eventDate: string | null;
  organiserId: string;
  reason: string | null;
  owed: { cents: number }[];
}): Promise<void> {
  const organiser = await prisma.organiser.findUnique({
    where: { id: input.organiserId },
    select: ORGANISER_RECIPIENTS_SELECT,
  });
  if (!organiser) return;
  const paid = input.owed.filter((o) => o.cents > 0);
  await sendEventCancelledByStartlineEmail(organiserNotificationRecipients(organiser), {
    eventId: input.eventId,
    eventTitle: input.eventTitle,
    eventDate: input.eventDate,
    reason: input.reason,
    effect: organiserCancellationEffect(input.owed),
    paidEntries: paid.length,
    refundCents: paid.reduce((sum, o) => sum + o.cents, 0),
    releasedEntries: input.owed.length - paid.length,
  });
}

async function notifyCancellation(input: {
  eventId: string;
  eventTitle: string;
  eventDate: string | null;
  organiserId: string;
  reason: string | null;
  cancelledBy: "organiser" | "admin";
  owed: { email: string; userId: string | null; cents: number }[];
}) {
  const byEmail = new Map<string, { to: string; cents: number }>();
  const byUser = new Map<string, number>();
  for (const o of input.owed) {
    const to = o.email?.trim();
    if (to && to.includes("@")) {
      const key = to.toLowerCase();
      const existing = byEmail.get(key);
      byEmail.set(key, { to: existing?.to ?? to, cents: (existing?.cents ?? 0) + o.cents });
    }
    if (o.userId) byUser.set(o.userId, (byUser.get(o.userId) ?? 0) + o.cents);
  }

  if (byUser.size > 0) {
    await prisma.userNotification.createMany({
      data: [...byUser.entries()].map(([userId, cents]) => ({
        userId,
        type: "EVENT_CANCELLED" as const,
        title: "Event cancelled",
        body:
          cents > 0
            ? `${input.eventTitle} has been cancelled. You are being refunded $${(cents / 100).toFixed(2)}, everything you paid including the booking fee. Allow 5 to 10 business days.`
            : `${input.eventTitle} has been cancelled and your entry released.`,
        eventId: input.eventId,
      })),
    });
  }

  const anyPaid = input.owed.some((o) => o.cents > 0);
  const anyFree = input.owed.some((o) => o.cents === 0);
  const effect = anyPaid
    ? anyFree
      ? "Every paid entry is being refunded in full and free entries are released."
      : "Every entrant is being refunded in full."
    : "Every entry is released. They were free, so there is nothing to refund.";

  await prisma.notification.create({
    data: {
      organiserId: input.organiserId,
      eventId: input.eventId,
      type: "EVENT_CANCELLED",
      title: "Event cancelled",
      body:
        input.cancelledBy === "admin"
          ? `Startline cancelled "${input.eventTitle}". ${effect}`
          : `"${input.eventTitle}" is cancelled. ${effect}`,
    },
  });

  if (input.cancelledBy === "admin") {
    await emailOrganiserOfAdminCancel(input).catch((err) =>
      console.error("Admin cancellation email to the organiser failed:", err),
    );
  }

  await sendEventCancelledEmails(
    [...byEmail.values()].map(({ to, cents }) => ({
      to,
      data: {
        eventId: input.eventId,
        eventTitle: input.eventTitle,
        eventDate: input.eventDate,
        refundCents: cents,
        reason: input.reason,
        cancelledBy: input.cancelledBy,
      },
    })),
  );
}

export async function cancellationPreview(eventId: string): Promise<{ entries: number; paidEntries: number; refundCents: number }> {
  const rows = await prisma.registration.findMany({
    where: { eventId, status: { in: [...HELD_STATUSES, "REFUNDED"] } },
    select: owedSelect,
  });
  let paidEntries = 0;
  let refundCents = 0;
  let entries = 0;
  for (const r of rows) {
    if (r.status !== "REFUNDED") entries++;
    if (!r.stripePaymentIntentId) continue;
    const owed = entryCancellationOwedCents(r);
    if (owed > 0) {
      paidEntries++;
      refundCents += owed;
    }
  }
  return { entries, paidEntries, refundCents };
}
