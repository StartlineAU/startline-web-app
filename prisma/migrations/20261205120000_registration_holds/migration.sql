-- CreateTable
CREATE TABLE "registration_holds" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "paymentIntentId" TEXT,
    "people" INTEGER NOT NULL,
    "tierUnits" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "registration_holds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "registration_holds_paymentIntentId_key" ON "registration_holds"("paymentIntentId");

-- CreateIndex
CREATE INDEX "registration_holds_eventId_expiresAt_idx" ON "registration_holds"("eventId", "expiresAt");

-- CreateIndex
CREATE INDEX "registration_holds_expiresAt_idx" ON "registration_holds"("expiresAt");

-- AddForeignKey
ALTER TABLE "registration_holds" ADD CONSTRAINT "registration_holds_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
