-- F1.6-B: services sharing one occupancy capacity. Additive only: every existing row keeps NULL
-- (its own agenda), so no historical record is touched.
ALTER TABLE "Item" ADD COLUMN "scheduleGroupId" TEXT;

CREATE INDEX "Item_businessId_scheduleGroupId_idx" ON "Item"("businessId", "scheduleGroupId");

-- Only services with an agenda can share one. Products and services without appointments cannot.
ALTER TABLE "Item" ADD CONSTRAINT "Item_scheduleGroupId_appointment_service_check"
  CHECK ("scheduleGroupId" IS NULL OR ("type" = 'SERVICE' AND "requiresAppointment" = true));
