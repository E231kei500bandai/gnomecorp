-- Danbo-model rebuild: fixed-size banner ad units. Ad data to date is test-only,
-- so clear the transactional tables before adding the new required columns.
-- Publishers + their tokens are kept; zones are reseeded as placement units.
DELETE FROM "AdDecision";
DELETE FROM "AdStatDay";
DELETE FROM "AdStatHourLocal";
DELETE FROM "PublisherPayout";
DELETE FROM "PublisherEarning";
DELETE FROM "Creative";
DELETE FROM "Campaign";
DELETE FROM "AdLedgerEntry";
DELETE FROM "AdAccount";
DELETE FROM "AdProcessedPosting";
DELETE FROM "AdUnmatchedDeposit";
DELETE FROM "Zone";

-- CreateEnum
CREATE TYPE "Placement" AS ENUM ('DESKTOP_HEADER', 'DESKTOP_FOOTER', 'MOBILE_HEADER', 'MOBILE_FOOTER');

-- AlterTable
ALTER TABLE "Zone" DROP COLUMN "description",
DROP COLUMN "formats",
ADD COLUMN     "height" INTEGER NOT NULL,
ADD COLUMN     "placement" "Placement" NOT NULL,
ADD COLUMN     "width" INTEGER NOT NULL;

-- AlterTable
ALTER TABLE "Campaign" DROP COLUMN "ctx",
DROP COLUMN "publishers",
ADD COLUMN     "landingUrl" TEXT NOT NULL,
ADD COLUMN     "publisherId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "Creative" DROP COLUMN "body",
DROP COLUMN "ctaLabel",
DROP COLUMN "headline",
DROP COLUMN "kind",
DROP COLUMN "landingCheckedAt",
DROP COLUMN "landingUrl",
ALTER COLUMN "asset" SET NOT NULL,
ALTER COLUMN "assetMime" SET NOT NULL,
ALTER COLUMN "width" SET NOT NULL,
ALTER COLUMN "height" SET NOT NULL;

-- CreateIndex
CREATE INDEX "Campaign_publisherId_idx" ON "Campaign"("publisherId");

-- CreateIndex
CREATE INDEX "Creative_campaignId_status_width_height_idx" ON "Creative"("campaignId", "status", "width", "height");

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

