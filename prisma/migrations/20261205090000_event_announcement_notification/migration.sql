-- AlterEnum
ALTER TYPE "UserNotificationType" ADD VALUE 'EVENT_ANNOUNCEMENT';

-- AlterTable
ALTER TABLE "user_notifications" ADD COLUMN "announcementId" TEXT;

-- CreateIndex
CREATE INDEX "user_notifications_announcementId_idx" ON "user_notifications"("announcementId");

-- AddForeignKey
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
