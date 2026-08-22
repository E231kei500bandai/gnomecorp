-- AlterTable
ALTER TABLE "User" ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedById" TEXT,
ADD COLUMN     "suspendedReason" VARCHAR(500);

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "suspendedWithOwner" BOOLEAN NOT NULL DEFAULT false;
