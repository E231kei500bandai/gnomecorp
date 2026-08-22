-- AlterEnum
ALTER TYPE "ConflictStatus" ADD VALUE 'FLAGGED';

-- AlterTable
ALTER TABLE "IdentityConflict" ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedBy" TEXT;
