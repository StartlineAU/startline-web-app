-- AlterEnum
ALTER TYPE "UserNotificationType" ADD VALUE 'REVIEW_REMINDER';

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "reviewRemindersSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "registrations" ADD COLUMN     "reviewReminderSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "notifyReviewReminders" BOOLEAN NOT NULL DEFAULT true;

-- Backfill: events that finished more than two days before this shipped are
-- not given a review reminder now. Without this the first sweeps after deploy would
-- ask every athlete about every race they have ever run. Events that finished
-- in the last two days are left for the worker, which still sends inside its
-- window (lib/review-reminders.ts).
UPDATE "events"
SET "reviewRemindersSentAt" = CURRENT_TIMESTAMP
WHERE "status" IN ('ARCHIVED', 'CANCELLED')
  AND ("endsAtUtc" IS NULL OR "endsAtUtc" < CURRENT_TIMESTAMP - INTERVAL '2 days');
