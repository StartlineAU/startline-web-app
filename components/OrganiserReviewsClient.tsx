"use client";

import { Suspense, useCallback, useState, type ComponentProps } from "react";
import { useSearchParams } from "next/navigation";
import ReviewsSection, { type Review, type ReviewEventOption } from "@/components/organiser/ReviewsSection";
import { REVIEW_EVENT_PARAM } from "@/lib/review-helpers";
import type { PublicReview } from "@/lib/reviews";

type Props = {
  organiserId: string;
  initialReviews: PublicReview[];
  events: ReviewEventOption[];
  readOnly?: boolean;
};

export default function OrganiserReviewsClient({
  organiserId,
  initialReviews,
  events,
  readOnly = false,
}: Props) {
  const [reviews, setReviews] = useState<Review[]>(initialReviews);

  const onNewReview = useCallback((r: Review) => {
    // An edit comes back with the id it already had: replace that card rather
    // than prepend a copy (#374 showed one review three times).
    setReviews((prev) =>
      prev.some((p) => p.id === r.id)
        ? prev.map((p) => (p.id === r.id ? r : p))
        : [r, ...prev],
    );
  }, []);

  const section = {
    reviews,
    organiserId,
    events,
    loading: false,
    onNewReview,
    readOnly,
  };

  return (
    <div className="mt-10">
      {/* The organiser page is statically rendered, so reading the query needs
          a Suspense boundary. The fallback is the same section with no link,
          which is what the prerendered HTML shows. */}
      <Suspense fallback={<ReviewsSection {...section} />}>
        <LinkedReviewsSection {...section} />
      </Suspense>
    </div>
  );
}

/** The section, opened on the event a review link names (?review=<eventId>, #637). */
function LinkedReviewsSection(props: ComponentProps<typeof ReviewsSection>) {
  const searchParams = useSearchParams();
  return <ReviewsSection {...props} linkedEventId={searchParams.get(REVIEW_EVENT_PARAM)} />;
}
