-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaUrl" TEXT;
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaType" TEXT;
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaAlt" TEXT;
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaLink" TEXT;
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaAutoplay" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "SiteSettings" ADD COLUMN "topMediaLoop" BOOLEAN NOT NULL DEFAULT true;
