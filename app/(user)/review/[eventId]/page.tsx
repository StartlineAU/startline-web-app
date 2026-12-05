import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import { reviewFormPath } from "@/lib/review-helpers";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/** Event ids are uuids; the seed's are readable slugs. Anything else is not one. */
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/**
 * /review/<eventId>: the review form for an event, on its organiser's page
 * (#637). The feed notice only knows the event, so it links here and this
 * finds the organiser. The organiser page handles signing in.
 */
export default async function ReviewEventRedirect({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  if (!ID_PATTERN.test(eventId)) notFound();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, organiserId: true },
  });
  if (!event) notFound();

  redirect(reviewFormPath(event.organiserId, event.id));
}
