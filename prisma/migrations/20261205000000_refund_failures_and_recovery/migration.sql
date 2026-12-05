-- A refund Stripe accepted and later failed (charge.refund.updated, #636).
ALTER TABLE "registrations" ADD COLUMN "refundFailedAt" TIMESTAMP(3),
ADD COLUMN "refundFailureReason" TEXT,
ADD COLUMN "refundFailureResolvedAt" TIMESTAMP(3);

CREATE INDEX "registrations_refundFailedAt_idx" ON "registrations"("refundFailedAt");

-- When an amount owed after payout was recovered from the organiser (#636).
ALTER TABLE "payment_adjustments" ADD COLUMN "recoveredAt" TIMESTAMP(3),
-- A refund in Stripe that failed after it was recorded (#636).
ADD COLUMN "refundFailedAt" TIMESTAMP(3);
