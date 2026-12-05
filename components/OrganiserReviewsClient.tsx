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
      <Suspense fallback={<ReviewsSection {...section} />}>
        <LinkedReviewsSection {...section} />
      </Suspense>
    </div>
  );
}

function LinkedReviewsSection(props: ComponentProps<typeof ReviewsSection>) {
  const searchParams = useSearchParams();
  return <ReviewsSection {...props} linkedEventId={searchParams.get(REVIEW_EVENT_PARAM)} />;
}
