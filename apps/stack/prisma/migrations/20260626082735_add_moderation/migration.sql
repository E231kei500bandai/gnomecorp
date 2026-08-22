-- CreateEnum
CREATE TYPE "ModerationStatus" AS ENUM ('NONE', 'SUSPENDED', 'BANNED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'MODERATION_ACTION';

-- AlterEnum
ALTER TYPE "PublicationStatus" ADD VALUE 'BANNED';

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "moderatedAt" TIMESTAMP(3),
ADD COLUMN     "moderatedById" TEXT,
ADD COLUMN     "moderation" "ModerationStatus" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "moderationReason" VARCHAR(500);

-- AlterTable
ALTER TABLE "Publication" ADD COLUMN     "moderatedAt" TIMESTAMP(3),
ADD COLUMN     "moderatedById" TEXT,
ADD COLUMN     "moderationReason" VARCHAR(500);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "moderatedAt" TIMESTAMP(3),
ADD COLUMN     "moderatedById" TEXT,
ADD COLUMN     "moderation" "ModerationStatus" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "moderationReason" VARCHAR(500);

-- CreateIndex
CREATE INDEX "Post_moderation_idx" ON "Post"("moderation");

-- CreateIndex
CREATE INDEX "User_moderation_idx" ON "User"("moderation");
