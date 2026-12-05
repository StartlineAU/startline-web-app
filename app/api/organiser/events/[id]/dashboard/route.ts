import { NextRequest, NextResponse } from "next/server";
import { requireOrganiser } from "@/lib/organiser-api-auth";
import prisma from "@/lib/prisma";
import { effectiveEventStatus } from "@/lib/event-lifecycle";
import { entryOrganiserNetCents, ticketFeeBreakdown } from "@/lib/platform-fee";
import { idParams } from "@/lib/schemas";
import { checkInWindow, checkInWindowJson } from "@/lib/check-in-window";
import { publishedEditNeedsReview } from "@/lib/event-revision";
import { heldPlaces } from "@/lib/registration-holds";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireOrganiser();
  if (auth.error) return auth.error;
  const session = auth.session;

  const parsedParams = idParams.safeParse(await params);
  if (!parsedParams.success) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  const { id } = parsedParams.data;

  try {
    const event = await prisma.event.findUnique({
      where: { id },
      include: { organiser: { select: { orgName: true } } },
    });

    if (!event)                            return NextResponse.json({ error: "Not found." },  { status: 404 });
    if (event.organiserId !== session.sub) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    // Finished (ARCHIVED) events keep their dashboard: results are entered
    // after the race, so closing it at the finish line locked organisers out
    // of the one job left to do (#561).
    const status = effectiveEventStatus(event);
    if (status !== "APPROVED" && status !== "IN_PROGRESS" && status !== "ARCHIVED") {
      return NextResponse.json({ error: "Dashboard only available for published events." }, { status: 409 });
    }

    const waves = (event.waves as { label: string; price: string; qty?: number }[]) ?? [];
    const lowestPrice = waves.length
      ? Math.min(...waves.map(w => parseFloat(w.price || "0")))
      : 0;

    // Prefer real registration data when it exists, fall back to the estimate.
    const [registrations, registrationCount, checkedInCount] = await Promise.all([
      prisma.registration.findMany({
        where:   { eventId: id, status: "CONFIRMED" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true, athleteName: true, athleteEmail: true, category: true,
          waveLabel: true, gender: true, medicalNotes: true, checkedInAt: true,
          amountCents: true, platformFeeCents: true, stripeFeeCents: true, feeStructure: true, createdAt: true,
        },
      }),
      prisma.registration.count({ where: { eventId: id, status: "CONFIRMED" } }),
      prisma.registration.count({ where: { eventId: id, status: "CONFIRMED", checkedInAt: { not: null } } }),
    ]);

    const soldByWave: Record<string, number> = {};
    for (const r of registrations) {
      if (r.waveLabel) soldByWave[r.waveLabel] = (soldByWave[r.waveLabel] ?? 0) + 1;
    }
    // Places held by athletes paying right now (#639). Not sold yet, but not
    // available either, so the organiser sees why a tier reads full.
    const held = await heldPlaces(prisma, id);
    const wavesWithSold = waves.map(w => ({ ...w, sold: soldByWave[w.label] ?? 0, held: held.byWave[w.label] ?? 0 }));

    const count = registrationCount;
    const hasRealData = count > 0;

    // Net is what reaches the organiser's payout: the ticket price less any
    // booking fee they absorbed and less the Stripe processing fee (#470).
    let grossCents: number;
    let platformFeeCents: number;
    let stripeFeeCents: number;
    let netCents: number;
    if (hasRealData) {
      grossCents       = registrations.reduce((sum, r) => sum + r.amountCents, 0);
      platformFeeCents = registrations.reduce((sum, r) => sum + r.platformFeeCents, 0);
      stripeFeeCents   = registrations.reduce((sum, r) => sum + r.stripeFeeCents, 0);
      netCents         = registrations.reduce((sum, r) => sum + entryOrganiserNetCents(r), 0);
    } else {
      const perTicket  = ticketFeeBreakdown(Math.round(lowestPrice * 100), event.feeStructure);
      grossCents       = Math.round(lowestPrice * 100) * count;
      platformFeeCents = perTicket.platformFeeCents * count;
      stripeFeeCents   = perTicket.stripeFeeCents * count;
      netCents         = perTicket.organiserReceivesCents * count;
    }
    const gross = grossCents / 100;
    const fees  = platformFeeCents / 100;
    const netPayout = netCents / 100;

    const recentRegistrations = registrations.slice(0, 20).map((r: { id: string; athleteName: string | null; athleteEmail: string | null; category: string | null; waveLabel: string | null; gender: string | null; medicalNotes: string | null; checkedInAt: Date | null; amountCents: number; platformFeeCents: number; createdAt: Date }) => ({
      id:           r.id,
      name:         r.athleteName,
      email:        r.athleteEmail,
      category:     r.category,
      wave:         r.waveLabel,
      gender:       r.gender,
      medicalNotes: r.medicalNotes,
      checkedInAt:  r.checkedInAt,
      amount:       r.amountCents / 100,
      createdAt:    r.createdAt,
    }));

    const announcements = await prisma.announcement.findMany({
      where:   { eventId: id },
      orderBy: { createdAt: "desc" },
      select:  { id: true, title: true, body: true, createdAt: true },
    });

    return NextResponse.json({
      event: {
        id:                event.id,
        title:             event.title,
        status,
        organiserName:     event.organiser.orgName,
        discipline:        event.discipline,
        eventDate:         event.eventDate,
        endDate:           event.endDate,
        startTime:         event.startTime,
        endTime:           event.endTime,
        venue:             event.venue,
        city:              event.city,
        state:             event.state,
        cap:               event.cap,
        registrationCount: count,
        // People in checkouts still paying, whose places are held (#639).
        heldCount:         held.total,
        checkedInCount,
        timeZone:          event.timeZone,
        // When athletes can check in, and whether the organiser opened it early (#543).
        checkIn:           checkInWindowJson(checkInWindow(event)),
        coverImageUrl:     event.coverImageUrl,
        waves: wavesWithSold,
        feeStructure:      event.feeStructure,
        categories:        event.categories,
        // An unverified organiser's edit to a live event waits for Startline,
        // and entrants are only emailed once it is approved.
        editNeedsReview:   publishedEditNeedsReview(session.verified, event.status),
      },
      payout: {
        registrationCount: count,
        lowestTicketPrice: lowestPrice,
        grossRevenue:      gross,
        platformFees:      fees,
        stripeFees:        stripeFeeCents / 100,
        estimatedPayout:   netPayout,
        feeStructure:      event.feeStructure, // "athlete" | "organiser"
        isEstimate:        !hasRealData,
        note: hasRealData
          ? "Based on confirmed registrations."
          : "Estimate based on lowest ticket price × registration count. Actual amounts depend on ticket tier mix.",
      },
      recentRegistrations,
      announcements,
    });
  } catch (err) {
    console.error("Dashboard API error:", err);
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}
