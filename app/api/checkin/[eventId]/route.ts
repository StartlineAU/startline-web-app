import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUserSession } from "@/lib/amplify-server";
import { z } from "zod";
import { checkInWindow, type CheckInState } from "@/lib/check-in-window";
import { entryCheckInRefusal, pickSelfCheckInEntry } from "@/lib/check-in-entries";
import { loadSelfCheckInEntries, presentSelfCheckInEntry } from "@/lib/self-check-in";

const eventIdParams = z.object({ eventId: z.string().min(1).max(255) });
const checkInBody = z.object({
  registrationId: z.string().min(1).max(255).optional(),
});

const EVENT_SELECT = {
  title: true,
  eventDate: true,
  endDate: true,
  startTime: true,
  endTime: true,
  timeZone: true,
  startsAtUtc: true,
  endsAtUtc: true,
  checkInLeadMinutes: true,
  state: true,
  venue: true,
  city: true,
  status: true,
} as const;

type CheckInEvent = {
  title: string;
  eventDate: string;
  endDate: string | null;
  startTime: string;
  endTime: string;
  timeZone: string;
  startsAtUtc: Date | null;
  endsAtUtc: Date | null;
  checkInLeadMinutes: number | null;
  state: string;
  venue: string;
  city: string;
  status: string;
};

function checkInPayload(event: CheckInEvent) {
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

  return {
    state: window.state as CheckInState,
    opensAt: window.opensAt?.toISOString() ?? null,
    closesAt: window.closesAt?.toISOString() ?? null,
  };
}

/**
 * The athlete's own entries here, and which one this request is about.
 * Check-in is per entry (#624): someone holding a solo place and a team place
 * is racing twice and checks in twice, so nothing is chosen for them.
 */
async function resolveEntry(
  eventId: string,
  session: { sub: string; email: string },
  registrationId?: string,
) {
  const entries = await loadSelfCheckInEntries(eventId, session);
  return { entries, pick: pickSelfCheckInEntry(entries, registrationId) };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const parsed = eventIdParams.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid event." }, { status: 400 });
  const { eventId } = parsed.data;

  const registrationId =
    new URL(req.url).searchParams.get("registrationId")?.trim() || undefined;

  const found = await prisma.event.findFirst({
    where: { id: eventId, status: { in: ["APPROVED", "IN_PROGRESS", "ARCHIVED"] } },
    select: { ...EVENT_SELECT, bibMode: true },
  });
  if (!found) return NextResponse.json({ error: "Event not found." }, { status: 404 });
  const { bibMode, ...event } = found;

  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const { entries, pick } = await resolveEntry(eventId, session, registrationId);
  if (registrationId && "error" in pick) {
    return NextResponse.json({ error: "Registration not found." }, { status: 404 });
  }

  return NextResponse.json({
    event,
    // Null when the athlete holds several entries and has not said which.
    registration: "entry" in pick ? presentSelfCheckInEntry(pick.entry, { bibMode }) : null,
    entries: entries.map((entry) => presentSelfCheckInEntry(entry, { bibMode })),
    checkIn: checkInPayload(event),
  });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const parsed = eventIdParams.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid event." }, { status: 400 });
  const { eventId } = parsed.data;

  const body = await req.json().catch(() => null);
  const parsedBody = checkInBody.safeParse(body);
  const registrationId = parsedBody.success ? parsedBody.data.registrationId : undefined;

  const event = await prisma.event.findFirst({
    where: { id: eventId, status: { in: ["APPROVED", "IN_PROGRESS", "ARCHIVED"] } },
    select: EVENT_SELECT,
  });
  if (!event) return NextResponse.json({ error: "Event not found." }, { status: 404 });

  const { pick } = await resolveEntry(eventId, session, registrationId);
  if ("error" in pick) {
    if (pick.error === "CHOOSE_ENTRY") {
      return NextResponse.json(
        {
          error: "You have more than one entry in this event. Choose which one to check in.",
          code: "CHOOSE_ENTRY",
        },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: "You are not registered for this event." }, { status: 404 });
  }
  const registration = pick.entry;

  // The same entry twice is the one duplicate refused. The first timestamp stays.
  const refusal = entryCheckInRefusal(registration);
  if (refusal === "ALREADY_CHECKED_IN") {
    return NextResponse.json(
      {
        error: "This entry is already checked in.",
        code: refusal,
        checkedInAt: registration.checkedInAt,
      },
      { status: 409 },
    );
  }
  if (refusal) {
    return NextResponse.json({ error: "This entry can't be checked in.", code: refusal }, { status: 409 });
  }

  const checkIn = checkInPayload(event);
  if (checkIn.state !== "open") {
    return NextResponse.json(
      {
        error: checkIn.state === "before"
          ? "Check-in isn't open yet."
          : "Check-in is closed for this event.",
        checkIn,
      },
      { status: 409 },
    );
  }

  // Only this entry, and only if nothing checked it in meanwhile (a double tap,
  // or the organiser scanning its ticket at the same moment). Other entries
  // under the same email are separate races and are left alone.
  const checkedInAt = new Date();
  const claimed = await prisma.registration.updateMany({
    where: { id: registration.id, eventId, status: "CONFIRMED", checkedInAt: null },
    data: { checkedInAt },
  });
  if (claimed.count === 0) {
    const current = await prisma.registration.findUnique({
      where: { id: registration.id },
      select: { checkedInAt: true },
    });
    return NextResponse.json(
      current?.checkedInAt
        ? { error: "This entry is already checked in.", code: "ALREADY_CHECKED_IN", checkedInAt: current.checkedInAt }
        : { error: "This entry is no longer active.", code: "NOT_ACTIVE" },
      { status: 409 },
    );
  }

  return NextResponse.json({ checkedInAt, registrationId: registration.id });
}
