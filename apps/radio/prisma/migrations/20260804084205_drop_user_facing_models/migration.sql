
-- AlterEnum
BEGIN;
CREATE TYPE "AssetKind_new" AS ENUM ('MUSIC', 'IDENT', 'SWEEPER', 'LINER', 'JINGLE', 'BED', 'STINGER', 'DROP', 'PROMO', 'SPOT', 'SKIT', 'DJ_SOLO', 'SONG_INTRO', 'GENERAL_CHATTER', 'TIME_OF_DAY', 'LINK_TO_BREAK', 'LINK_TO_NEWS', 'NEWS', 'MARKET_WRAP', 'EVERGREEN', 'FILLER', 'CALIBRATION');
ALTER TABLE "Track" ALTER COLUMN "kind" TYPE "AssetKind_new" USING ("kind"::text::"AssetKind_new");
ALTER TABLE "ClockPosition" ALTER COLUMN "kind" TYPE "AssetKind_new" USING ("kind"::text::"AssetKind_new");
ALTER TABLE "LogItem" ALTER COLUMN "kind" TYPE "AssetKind_new" USING ("kind"::text::"AssetKind_new");
ALTER TABLE "Spin" ALTER COLUMN "kind" TYPE "AssetKind_new" USING ("kind"::text::"AssetKind_new");
ALTER TYPE "AssetKind" RENAME TO "AssetKind_old";
ALTER TYPE "AssetKind_new" RENAME TO "AssetKind";
DROP TYPE "public"."AssetKind_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "SourceType_new" AS ENUM ('CATEGORY', 'ASSET', 'POOL', 'BREAK');
ALTER TABLE "ClockPosition" ALTER COLUMN "sourceType" TYPE "SourceType_new" USING ("sourceType"::text::"SourceType_new");
ALTER TYPE "SourceType" RENAME TO "SourceType_old";
ALTER TYPE "SourceType_new" RENAME TO "SourceType";
DROP TYPE "public"."SourceType_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "Consent" DROP CONSTRAINT "Consent_userId_fkey";

-- DropForeignKey
ALTER TABLE "Mail" DROP CONSTRAINT "Mail_consentId_fkey";

-- DropForeignKey
ALTER TABLE "Mail" DROP CONSTRAINT "Mail_stationId_fkey";

-- DropForeignKey
ALTER TABLE "Mail" DROP CONSTRAINT "Mail_userId_fkey";

-- DropForeignKey
ALTER TABLE "Request" DROP CONSTRAINT "Request_stationId_fkey";

-- DropForeignKey
ALTER TABLE "Request" DROP CONSTRAINT "Request_trackId_fkey";

-- DropForeignKey
ALTER TABLE "Request" DROP CONSTRAINT "Request_userId_fkey";

-- DropTable
DROP TABLE "Consent";

-- DropTable
DROP TABLE "Mail";

-- DropTable
DROP TABLE "Request";

-- DropEnum
DROP TYPE "MailStatus";

