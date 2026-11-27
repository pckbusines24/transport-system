-- Full Vehicle Tracking. Additive only: nullable columns, no existing data
-- changes except stamping each firm's tracking start date with the day this
-- goes live (IST), so years of old trips do not flood the Active list.
ALTER TABLE "Chalan" ADD COLUMN IF NOT EXISTS "trackingStatus" TEXT;
ALTER TABLE "Chalan" ADD COLUMN IF NOT EXISTS "trackingRemark" TEXT;
ALTER TABLE "Chalan" ADD COLUMN IF NOT EXISTS "trackingUpdatedAt" TIMESTAMP(3);
ALTER TABLE "Chalan" ADD COLUMN IF NOT EXISTS "trackingUpdatedById" TEXT;
ALTER TABLE "Chalan" ADD COLUMN IF NOT EXISTS "trackingCompletedAt" TIMESTAMP(3);
ALTER TABLE "Chalan" ADD COLUMN IF NOT EXISTS "trackingCompletedById" TEXT;

ALTER TABLE "BrokerSlip" ADD COLUMN IF NOT EXISTS "trackingStatus" TEXT;
ALTER TABLE "BrokerSlip" ADD COLUMN IF NOT EXISTS "trackingRemark" TEXT;
ALTER TABLE "BrokerSlip" ADD COLUMN IF NOT EXISTS "trackingUpdatedAt" TIMESTAMP(3);
ALTER TABLE "BrokerSlip" ADD COLUMN IF NOT EXISTS "trackingUpdatedById" TEXT;
ALTER TABLE "BrokerSlip" ADD COLUMN IF NOT EXISTS "trackingCompletedAt" TIMESTAMP(3);
ALTER TABLE "BrokerSlip" ADD COLUMN IF NOT EXISTS "trackingCompletedById" TEXT;

ALTER TABLE "Firm" ADD COLUMN IF NOT EXISTS "trackingStatuses" JSONB;
ALTER TABLE "Firm" ADD COLUMN IF NOT EXISTS "trackingStartDate" TIMESTAMP(3);
-- go-live day in IST, stored as that day's IST midnight
UPDATE "Firm"
SET "trackingStartDate" = (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC'
WHERE "trackingStartDate" IS NULL;
