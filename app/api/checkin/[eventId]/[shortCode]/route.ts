import { NextResponse } from "next/server";
import { entryBib } from "@/lib/team-entries";
import prisma from "@/lib/prisma";
import { getUserSession } from "@/lib/amplify-server";
import { checkinParams } from "@/lib/schemas";
import { checkInWindow } from "@/lib/check-in-window";
import { athleteSeesBibs } from "@/lib/race-features";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ eventId: string; shortCode: string }> },
) {
  const parsed = checkinParams.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid check-in link." }, { status: 400 });
  const { eventId, shortCode } = parsed.data;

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

  const registrationSelect = {
    id: true, athleteName: true, waveLabel: true, bibNumber: true,
    checkedInAt: true, team: { select: { name: true, bibNumber: true } },
  } as const;

  let registration = await prisma.registration.findFirst({
    where: {
      eventId,
      status: "CONFIRMED",
      detailsPending: false,
      athleteEmail: { equals: session.email, mode: "insensitive" },
    },
    select: registrationSelect,
  });
  if (!registration) {
    registration = await prisma.registration.findFirst({
      where: { eventId, status: "CONFIRMED", userId: session.sub, detailsPending: false },
      select: registrationSelect,
    });
  }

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
    registration: registration
      ? (({ team, ...rest }) => ({
          ...rest,
          bibNumber: athleteSeesBibs({ bibMode }) ? entryBib(registration) : null,
          teamName: team?.name ?? null,
        }))(registration)
      : null,
    checkIn: {
      state: window.state,
      opensAt: window.opensAt?.toISOString() ?? null,
      closesAt: window.closesAt?.toISOString() ?? null,
    },
  });
}
