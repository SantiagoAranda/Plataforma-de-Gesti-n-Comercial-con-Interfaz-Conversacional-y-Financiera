-- F1.7-A: Colombian holiday policy and per-date schedule exceptions. Additive only: every existing
-- business gets NORMAL (holidays keep the weekly schedule, so no agenda closes on deploy), every
-- existing service gets NULL (inherits the business policy). No reservation or schedule row is touched.
-- Reversal (manual, data-losing for F1.7 config only): DROP TABLE "ServiceScheduleException";
-- ALTER TABLE "Item" DROP COLUMN "holidayPolicy", DROP COLUMN "holidayWindows";
-- ALTER TABLE "Business" DROP COLUMN "holidayPolicy", DROP COLUMN "holidayWindows"; DROP TYPE "HolidayPolicy";

-- CreateEnum
CREATE TYPE "HolidayPolicy" AS ENUM ('CLOSED', 'NORMAL', 'SPECIAL');

-- AlterTable
ALTER TABLE "Business" ADD COLUMN     "holidayPolicy" "HolidayPolicy" NOT NULL DEFAULT 'NORMAL',
ADD COLUMN     "holidayWindows" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "holidayPolicy" "HolidayPolicy",
ADD COLUMN     "holidayWindows" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "ServiceScheduleException" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "itemId" TEXT,
    "date" DATE NOT NULL,
    "closed" BOOLEAN NOT NULL,
    "windows" JSONB NOT NULL DEFAULT '[]',
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceScheduleException_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceScheduleException_businessId_date_idx" ON "ServiceScheduleException"("businessId", "date");

-- AddForeignKey
ALTER TABLE "ServiceScheduleException" ADD CONSTRAINT "ServiceScheduleException_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceScheduleException" ADD CONSTRAINT "ServiceScheduleException_itemId_businessId_fkey" FOREIGN KEY ("itemId", "businessId") REFERENCES "Item"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;


-- One exception per date and scope. NULL itemId would be distinct in a plain unique index.
CREATE UNIQUE INDEX "ServiceScheduleException_business_date_key"
  ON "ServiceScheduleException"("businessId", "date") WHERE "itemId" IS NULL;
CREATE UNIQUE INDEX "ServiceScheduleException_item_date_key"
  ON "ServiceScheduleException"("businessId", "itemId", "date") WHERE "itemId" IS NOT NULL;

-- Window lists are JSON arrays; a closed date carries none. Interval rules are validated by the API.
ALTER TABLE "Business" ADD CONSTRAINT "Business_holidayWindows_array_check" CHECK (jsonb_typeof("holidayWindows") = 'array');
ALTER TABLE "Item" ADD CONSTRAINT "Item_holidayWindows_array_check" CHECK (jsonb_typeof("holidayWindows") = 'array');
ALTER TABLE "ServiceScheduleException" ADD CONSTRAINT "ServiceScheduleException_windows_check"
  CHECK (jsonb_typeof("windows") = 'array' AND ("closed" = false OR "windows" = '[]'::jsonb));
