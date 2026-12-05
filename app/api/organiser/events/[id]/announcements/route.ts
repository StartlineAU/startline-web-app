import { NextRequest, NextResponse } from "next/server";
import { requireOrganiser } from "@/lib/organiser-api-auth";
import prisma from "@/lib/prisma";
import { sanitizeHtml } from "@/lib/sanitize-html";
import { notifyEventAnnouncement } from "@/lib/notify-event-announcement";
import { stripHtml } from "@/lib/utils";
import { idParams } from "@/lib/schemas";
import { z } from "zod";

const announcementSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
});

// GET /api/organiser/events/[id]/announcements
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
      where:  { id },
      select: { organiserId: true },
    });
    if (!event)                          return NextResponse.json({ error: "Not found." },  { status: 404 });
    if (event.organiserId !== session.sub) return NextResponse.json({ error: "Forbidden." }, { status: 403 });

    const announcements = await prisma.announcement.findMany({
      where:   { eventId: id },
      orderBy: { createdAt: "desc" },
      select:  { id: true, title: true, body: true, createdAt: true },
    });

    return NextResponse.json(announcements);
  } catch {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}

// POST /api/organiser/events/[id]/announcements
export async function POST(
  req: NextRequest,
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
      where:  { id },
      select: {
        organiserId: true,
        status: true,
        title: true,
        organiser: { select: { orgName: true, contactName: true, email: true } },
      },
    });
    if (!event)                            return NextResponse.json({ error: "Not found." },  { status: 404 });
    if (event.organiserId !== session.sub) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    if (event.status !== "APPROVED" && event.status !== "IN_PROGRESS") {
      return NextResponse.json({ error: "Announcements can only be posted for live events." }, { status: 409 });
    }

    const parsed = announcementSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Title and body are required." }, { status: 400 });
    }
    const { title, body: text } = parsed.data;

    if (!title.trim()) return NextResponse.json({ error: "Title is required." }, { status: 400 });
    if (!text || !stripHtml(text)) {
      return NextResponse.json({ error: "Body is required." }, { status: 400 });
    }

    const announcement = await prisma.announcement.create({
      data: {
        eventId:     id,
        organiserId: session.sub,
        title:       title.trim(),
        body:        sanitizeHtml(text.trim()),
      },
      select: { id: true, title: true, body: true, createdAt: true },
    });

    // Everyone with a confirmed entry is emailed the announcement, and their
    // Activity card is flagged until they open the ticket (#625). A failure is
    // logged inside the helper: the announcement is already saved and must
    // still appear on every ticket.
    const organiserName =
      event.organiser.orgName || event.organiser.contactName || event.organiser.email;
    const emailed = await notifyEventAnnouncement({
      eventId:           id,
      announcementId:    announcement.id,
      eventTitle:        event.title,
      organiserName,
      announcementTitle: announcement.title,
      announcementBody:  announcement.body,
    });

    return NextResponse.json({ ...announcement, emailed }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}

// DELETE /api/organiser/events/[id]/announcements/[announcementId] — handled separately
