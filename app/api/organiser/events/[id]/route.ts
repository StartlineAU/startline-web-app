import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { requireOrganiser } from "@/lib/organiser-api-auth";
import prisma from "@/lib/prisma";
import { getEventCoords } from "@/lib/australia-coords";
import { notifyAdminsEventSubmitted } from "@/lib/notify-admins-event-submitted";
import { notifyOrganiserFollowers } from "@/lib/notify-organiser-followers";
import { eventPayloadSchema, idParams } from "@/lib/schemas";
import { checkTeamTierChange } from "@/lib/team-entries";
import { withUniqueSlug } from "@/lib/slugs";
import { hasAbn, ABN_REQUIRED_MESSAGE } from "@/lib/abn";
import { eventTimeData } from "@/lib/event-time";
import { sanitizeHtml } from "@/lib/sanitize-html";
import { tidyLocationText } from "@/lib/event-location";
import { checkEventLocation } from "@/lib/event-location-verify";
import { effectiveEventStatus, type PersistedEventStatus } from "@/lib/event-lifecycle";
import { cancelEventSchedules, syncEventSchedules } from "@/lib/event-scheduler";
import { EVENT_HAS_ENTRIES_ERROR, eventIdsWithEntries, isForeignKeyViolation } from "@/lib/event-deletion";
import { takesPayments } from "@/lib/event-approval";
import {
  isLiveEventStatus, organiserCanEditEvent, organiserEditBlockedMessage,
} from "@/lib/event-edit-policy";
import {
  MATERIAL_FIELD_GROUPS, baselineChanges, diffEventFields,
  ensureBaseline, materialChanges, recordEventChange,
} from "@/lib/event-change-log";
import { notifyEventChange } from "@/lib/notify-event-change";
import { notifyAdminsEventEditPending } from "@/lib/notify-event-revision";
import {
  definedPayload, pendingRevision, publishedEditNeedsReview, queueEventRevision,
} from "@/lib/event-revision";
import { withTicketFormat } from "@/lib/team-tickets";
import { parseTiers } from "@/lib/refund-policy";
import { freezeEventRefundTiers } from "@/lib/organisation-refund-policy";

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
    const event = await prisma.event.findUnique({ where: { id } });
    if (!event) return NextResponse.json({ error: "Not found." }, { status: 404 });
    if (event.organiserId !== session.sub) return NextResponse.json({ error: "Forbidden." }, { status: 403 });

    const enteredCount = event.status === "DRAFT"
      ? 0
      : await prisma.registration.count({ where: { eventId: id, status: "CONFIRMED" } });
    const revision = event.status === "APPROVED" ? await pendingRevision(id) : null;

    return NextResponse.json({
      ...event,
      description: event.description != null ? sanitizeHtml(event.description) : null,
      editContext: {
        enteredCount,
        materialFields: MATERIAL_FIELD_GROUPS,
        needsReview: publishedEditNeedsReview(session.verified, event.status),
        pendingRevision: revision,
      },
    });
  } catch {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}

const REQUIRED_ON_SUBMIT = ["title", "discipline", "eventDate", "startTime", "city", "state", "format", "level"] as const;

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireOrganiser();
  if (auth.error) return auth.error;
  const session = auth.session;

  const parsedParams = idParams.safeParse(await params);
  if (!parsedParams.success) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  const { id } = parsedParams.data;
  const raw: unknown = await req.json().catch(() => null);
  const parsedBody = eventPayloadSchema.safeParse(raw);
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: parsedBody.error.issues[0]?.message ?? "Invalid input." },
      { status: 400 },
    );
  }
  const body = withTicketFormat(parsedBody.data);
  const { submit, ...data } = body;

  try {
    const existing = await prisma.event.findUnique({ where: { id } });

    if (!existing)
      return NextResponse.json({ error: "Event not found." }, { status: 404 });
    if (existing.organiserId !== session.sub)
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });

    const currentStatus = effectiveEventStatus({
      status: existing.status,
      ...eventTimeData(existing),
    });
    if (!organiserCanEditEvent(currentStatus))
      return NextResponse.json(
        { error: organiserEditBlockedMessage(currentStatus) },
        { status: 409 },
      );

    const teamTierError = await checkTeamTierChange(id, existing, { waves: data.waves, format: data.format });
    if (teamTierError) return NextResponse.json({ error: teamTierError }, { status: 409 });

    if (submit) {
      const provided = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
      const merged = { ...existing, ...provided } as Record<string, unknown>;
      for (const field of REQUIRED_ON_SUBMIT) {
        if (!merged[field]) return NextResponse.json({ error: `${field} is required.` }, { status: 400 });
      }
      if (merged.registrationType === "external" && !merged.registrationUrl) {
        return NextResponse.json({ error: "registrationUrl is required for external registrations." }, { status: 400 });
      }
    }

    const locationError = await checkEventLocation(data, { submit, saved: existing });
    if (locationError) return NextResponse.json({ error: locationError }, { status: 400 });

    let abnOk = true;
    if (takesPayments(data.registrationType ?? existing.registrationType, data.waves ?? existing.waves)) {
      const org = await prisma.organiser.findUnique({
        where: { id: session.sub },
        select: { abn: true },
      });
      abnOk = hasAbn(org?.abn);
    }

    const live = isLiveEventStatus(currentStatus);
    const nextStatus: PersistedEventStatus = !submit || live
      ? currentStatus
      : existing.status === "PENDING" || existing.status === "REJECTED"
        ? "PENDING"
        : session.verified && abnOk
          ? "APPROVED"
          : "PENDING";

    const times = eventTimeData({
      eventDate: data.eventDate ?? existing.eventDate,
      endDate: data.endDate !== undefined ? data.endDate : existing.endDate,
      startTime: data.startTime ?? existing.startTime,
      endTime: data.endTime !== undefined ? data.endTime : existing.endTime,
      state: data.state ?? existing.state,
    });
    const lifecycleStatus = effectiveEventStatus({ status: nextStatus, ...times });

    let refundTiers: unknown = undefined;
    let refundPolicy: string | null | undefined = undefined;
    let refundFollowsOrg: boolean | undefined = undefined;
    if (data.refundFollowsOrg === true) {
      const org = await prisma.organiser.findUnique({
        where: { id: session.sub },
        select: { refundTiers: true, refundPolicy: true },
      });
      refundFollowsOrg = true;
      if (org?.refundTiers != null) {
        refundTiers = parseTiers(org.refundTiers);
        refundPolicy = org.refundPolicy ?? null;
      }
    } else if (data.refundFollowsOrg === false) {
      refundFollowsOrg = false;
      refundTiers = data.refundTiers ?? undefined;
      refundPolicy = data.refundPolicy ?? undefined;
    } else if (!existing.refundFollowsOrg) {
      refundTiers = data.refundTiers ?? undefined;
      refundPolicy = data.refundPolicy ?? undefined;
    }
    const refundTiersChanged =
      refundTiers !== undefined &&
      JSON.stringify(parseTiers(refundTiers)) !== JSON.stringify(parseTiers(existing.refundTiers));

    const coords = data.city && data.state ? getEventCoords(data.city, data.state) : null;
    const fields = {
      title:             data.title             ?? undefined,
      discipline:        data.discipline        ?? undefined,
      description:       data.description != null ? sanitizeHtml(data.description) : undefined,
      eventDate:         data.eventDate         ?? undefined,
      endDate:           data.endDate !== undefined ? data.endDate : undefined,
      startTime:         data.startTime         ?? undefined,
      endTime:           data.endTime           ?? undefined,
      venue:             data.venue   != null ? tidyLocationText(data.venue) : undefined,
      address:           data.address != null ? tidyLocationText(data.address) || null : undefined,
      city:              data.city    != null ? tidyLocationText(data.city) : undefined,
      state:             data.state             ?? undefined,
      latitude:          data.latitude          ?? (coords ? coords[0] : undefined),
      longitude:         data.longitude         ?? (coords ? coords[1] : undefined),
      format:            data.format            ?? undefined,
      level:             data.level             ?? undefined,
      categories:        (data.categories ?? undefined) as Prisma.InputJsonValue | undefined,
      cap:               data.cap !== undefined ? data.cap : undefined,
      minAge:            data.minAge            ?? undefined,
      waves:             (data.waves ?? undefined) as Prisma.InputJsonValue | undefined,
      inclusions:        data.inclusions        ?? undefined,
      extras:            data.extras            ?? undefined,
      activations:       data.activations       ?? undefined,
      refundTiers:       refundTiers as Prisma.InputJsonValue | undefined,
      refundPolicy,
      refundFollowsOrg,
      registrationType:  data.registrationType  ?? undefined,
      feeStructure:      data.feeStructure      ?? undefined,
      registrationUrl:   data.registrationUrl   ?? undefined,
      accessibilityInfo: data.accessibilityInfo ?? undefined,
      coverImageUrl:     data.coverImageUrl     ?? undefined,
      coverPosition:     data.coverPosition     ?? undefined,
      informationPdfs:   data.informationPdfs === undefined ? undefined : data.informationPdfs,
      photos:            Array.isArray(data.photos) ? data.photos : undefined,
      showContactName:   data.showContactName,
      showContactEmail:  data.showContactEmail,
      showContactPhone:  data.showContactPhone,
    };

    const wasDraft = existing.status === "DRAFT";
    const leavingDraft = wasDraft && lifecycleStatus !== "DRAFT";
    const changes = wasDraft
      ? []
      : diffEventFields(existing as unknown as Record<string, unknown>, fields as Record<string, unknown>);
    const material = materialChanges(changes);

    if (publishedEditNeedsReview(session.verified, currentStatus) && changes.length > 0) {
      if (refundTiersChanged) await prisma.$transaction((tx) => freezeEventRefundTiers(tx, id));
      const revision = await queueEventRevision({
        eventId: id,
        payload: definedPayload(fields as Record<string, unknown>),
        changes,
        submittedById: session.sub,
        submittedByEmail: auth.actorEmail ?? session.email,
      });
      await notifyAdminsEventEditPending({ eventId: id, changes })
        .catch((err) => console.error("Event edit review notify failed:", err));
      return NextResponse.json({
        id,
        status: existing.status,
        pendingReview: true,
        revisionId: revision.id,
      });
    }

    const renamed = data.title !== undefined && data.title !== existing.title;
    const changeId = randomUUID();

    const runUpdate = (slug: string | undefined) =>
      prisma.$transaction(async (tx) => {
        if (refundTiersChanged) await freezeEventRefundTiers(tx, id);
        const updated = await tx.event.update({
          where: { id },
          data: { slug, ...times, ...fields, status: lifecycleStatus },
        });

        if (!wasDraft && changes.length > 0) {
          await ensureBaseline(tx, existing as unknown as Parameters<typeof ensureBaseline>[1], session.verified);
        }
        if (leavingDraft || changes.length > 0) {
          await recordEventChange(tx, {
            id: changeId,
            eventId: id,
            eventTitle: updated.title,
            source: "ORGANISER",
            kind: leavingDraft ? "BASELINE" : "EDIT",
            changedById: session.sub,
            changedByEmail: auth.actorEmail ?? session.email,
            organiserVerified: session.verified,
            statusAtChange: currentStatus,
            changes: leavingDraft
              ? baselineChanges(updated as unknown as Record<string, unknown>)
              : changes,
          });
        }

        return updated;
      });

    const updated = renamed
      ? await withUniqueSlug(data.title!, runUpdate, { excludeId: id })
      : await runUpdate(undefined);

    await syncEventSchedules(updated).catch((err) =>
      console.error("Event lifecycle schedule sync failed:", err),
    );

    if (wasDraft && nextStatus === "APPROVED") {
      await prisma.organiser
        .findUnique({ where: { id: updated.organiserId }, select: { orgName: true } })
        .then((org) =>
          notifyOrganiserFollowers({
            organiserId: updated.organiserId,
            eventId: updated.id,
            eventTitle: updated.title,
            organiserName: org?.orgName,
            eventDate: updated.eventDate || null,
            city: updated.city || null,
          }),
        )
        .catch((err) => console.error("Follower notify failed:", err));
    }

    if (updated.status === "PENDING" && existing.status !== "PENDING") {
      await notifyAdminsEventSubmitted(updated.id)
        .catch((err) => console.error("Admin review notify failed:", err));
    }

    if (material.length > 0) {
      await notifyEventChange({
        eventId: updated.id,
        changes: material,
      }).catch((err) => console.error("Event change notify failed:", err));
    }

    return NextResponse.json({
      id:     updated.id,
      status: updated.status,
      ...(submit && !abnOk && !live ? { abnRequired: true, notice: ABN_REQUIRED_MESSAGE } : {}),
    });
  } catch (err) {
    console.error("Event update error:", err);
    return NextResponse.json({ error: "Failed to update event." }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireOrganiser();
  if (auth.error) return auth.error;
  const session = auth.session;
  if (session.role !== "OWNER") return NextResponse.json({ error: "Forbidden." }, { status: 403 });

  const parsedParams = idParams.safeParse(await params);
  if (!parsedParams.success) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  const { id } = parsedParams.data;

  try {
    const existing = await prisma.event.findUnique({
      where:  { id },
      select: { organiserId: true },
    });

    if (!existing) return NextResponse.json({ error: "Not found." }, { status: 404 });
    if (existing.organiserId !== session.sub) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    if ((await eventIdsWithEntries([id])).has(id)) {
      return NextResponse.json({ error: EVENT_HAS_ENTRIES_ERROR, code: "HAS_ENTRIES" }, { status: 409 });
    }

    await prisma.event.delete({ where: { id } });
    await cancelEventSchedules(id).catch((err) =>
      console.error("Event schedule cleanup failed:", err),
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (isForeignKeyViolation(err)) {
      return NextResponse.json({ error: EVENT_HAS_ENTRIES_ERROR, code: "HAS_ENTRIES" }, { status: 409 });
    }
    console.error("Event delete error:", err);
    return NextResponse.json({ error: "Failed to delete event." }, { status: 500 });
  }
}
