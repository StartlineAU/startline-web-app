import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import { reviewFormPath } from "@/lib/review-helpers";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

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
