import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  LIVE_EVENT_STATUSES,
  refreshEventLifecycle,
  transitionDueEvents,
} from "@/lib/event-lifecycle";
import { syncEventSchedules, type SchedulableEvent } from "@/lib/event-scheduler";
import {
  eventsOwingCancellationRefunds,
  processCancellationRefunds,
} from "@/lib/event-cancellation";
import { purgeExpiredPendingOrders } from "@/lib/pending-order";
import { sweepUncapturedAuthorisations } from "@/lib/authorisation-sweep";
import { reportCaught } from "@/lib/error-reporting";
import { notifyEventFinished, notifyFinishedEvents } from "@/lib/notify-event-finished";
import { sendDueReviewReminders } from "@/lib/review-reminders";

export const dynamic = "force-dynamic";

function authorised(req: NextRequest): boolean {
  const expected = process.env.EVENT_LIFECYCLE_SECRET;
  if (!expected) return false;

  const provided = req.headers.get("x-event-lifecycle-secret") ?? "";
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function run(req: NextRequest) {
  if (!authorised(req)) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const now = new Date();
  const eventId = req.nextUrl.searchParams.get("eventId")?.trim() || null;
  const sweep = req.nextUrl.searchParams.get("sweep") === "1" || !eventId;

  const refreshed = eventId ? await refreshEventLifecycle(eventId, now) : null;

  const transitions = sweep
    ? await transitionDueEvents(now)
    : { archived: 0, started: 0 };

  const events = await prisma.event.findMany({
    where: {
      ...(eventId
        ? { id: eventId }
        : { status: { in: [...LIVE_EVENT_STATUSES] } }),
    },
    orderBy: { endsAtUtc: "asc" },
    take: sweep ? 500 : 1,
    select: { id: true, status: true, startsAtUtc: true, endsAtUtc: true },
  });

  const failures: string[] = [];
  for (const event of events) {
    try {
      await syncEventSchedules(event as SchedulableEvent, now);
    } catch (err) {
      failures.push(event.id);
      console.error(`Event lifecycle schedule sync failed for ${event.id}:`, err);
    }
  }

  const cancellationRefunds = { events: 0, refunded: 0, failed: 0 };
  if (sweep) {
    for (const owingEventId of await eventsOwingCancellationRefunds()) {
      try {
        const result = await processCancellationRefunds(owingEventId);
        cancellationRefunds.events++;
        cancellationRefunds.refunded += result.refunded;
        cancellationRefunds.failed += result.failed;
      } catch (err) {
        console.error(`Cancellation refund retry failed for ${owingEventId}:`, err);
        reportCaught(err, "lifecycle:cancellation-refunds");
      }
    }
  }

  let finishedNotices = 0;
  try {
    if (sweep) {
      finishedNotices = await notifyFinishedEvents(now);
    } else if (eventId && refreshed === "ARCHIVED") {
      finishedNotices = (await notifyEventFinished(eventId, now)) ? 1 : 0;
    }
  } catch (err) {
    console.error("Event finished notices failed:", err);
    reportCaught(err, "lifecycle:finished-notices");
  }

  let authorisations: Record<string, number> | null = null;
  if (sweep) {
    try {
      const swept = await sweepUncapturedAuthorisations(now);
      authorisations = {
        found: swept.found,
        confirmed: swept.confirmed.length,
        released: swept.released.length,
        skipped: swept.skipped.length,
        failed: swept.failed.length,
        deferred: swept.deferred,
      };
    } catch (err) {
      console.error("Authorisation sweep failed:", err);
      reportCaught(err, "lifecycle:authorisation-sweep");
    }
  }

  if (sweep) await sendDueReviewReminders(now);

  let purgedOrders = 0;
  let purgedRateLimits = 0;
  if (sweep) {
    try {
      purgedOrders = await purgeExpiredPendingOrders(now);
      ({ count: purgedRateLimits } = await prisma.rateLimit.deleteMany({
        where: { resetAt: { lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
      }));
    } catch (err) {
      reportCaught(err, "lifecycle:housekeeping");
    }
  }

  if (failures.length > 0) {
    reportCaught(new Error(`Schedule sync failed for ${failures.length} event(s): ${failures.slice(0, 20).join(", ")}`), "lifecycle:schedule-sync");
  }

  return NextResponse.json({
    ok: failures.length === 0,
    checked: events.length,
    archived: transitions.archived,
    started: transitions.started,
    scheduleFailures: failures.length,
    cancellationRefunds,
    finishedNotices,
    authorisations,
    purgedOrders,
    purgedRateLimits,
  }, { status: failures.length === 0 ? 200 : 500 });
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
