import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUserSession } from "@/lib/amplify-server";
import { checkinParams } from "@/lib/schemas";
import { checkInWindow } from "@/lib/check-in-window";
import { pickSelfCheckInEntry } from "@/lib/check-in-entries";
import { loadSelfCheckInEntries, presentSelfCheckInEntry } from "@/lib/self-check-in";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ eventId: string; shortCode: string }> },
) {
  const parsed = checkinParams.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid check-in link." }, { status: 400 });
  const { eventId, shortCode } = parsed.data;

  // The shortCode is the event's unguessable check-in code. Resolving by it
  // (not eventId alone) means a mistyped or fabricated link gets a 404.
  const found = await prisma.event.findFirst({
    where: {
      id: eventId,
      checkInCode: shortCode,
      status: { in: ["APPROVED", "IN_PROGRESS", "ARCHIVED"] },
    },
    select: {
      title: true, eventDate: true, endDate: true,
      startTime: true, endTime: true, timeZone: true,
      startsAtUtc: true, endsAtUtc: true, checkInLeadMinutes: true, status: true,
      venue: true, city: true, state: true,
      bibMode: true,
    },
  });
  if (!found) return NextResponse.json({ error: "Event not found." }, { status: 404 });
  const { bibMode, ...event } = found;

  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  // Every entry the athlete may check themselves in for. One is shown
  // straight away; several are listed so they choose which race they are
  // checking in for (#624), rather than the database picking one.
  const entries = await loadSelfCheckInEntries(eventId, session);
  const pick = pickSelfCheckInEntry(entries);

  const window = checkInWindow({
    eventDate: event.eventDate,
    endDate: event.endDate,
    startTime: event.startTime,
    endTime: event.endTime,
    timeZone: event.timeZone,
    state: event.state,
    status: event.status,
    startsAtUtc: event.startsAtUtc,
    endsAtUtc: event.endsAtUtc,
    checkInLeadMinutes: event.checkInLeadMinutes,
  });

  return NextResponse.json({
    event,
    registration: "entry" in pick ? presentSelfCheckInEntry(pick.entry, { bibMode }) : null,
    entries: entries.map((entry) => presentSelfCheckInEntry(entry, { bibMode })),
    checkIn: {
      state: window.state,
      opensAt: window.opensAt?.toISOString() ?? null,
      closesAt: window.closesAt?.toISOString() ?? null,
    },
  });
}
