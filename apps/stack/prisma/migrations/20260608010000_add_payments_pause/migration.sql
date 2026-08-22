-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN "paymentsPaused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SiteSettings" ADD COLUMN "paymentsMessage" TEXT;
