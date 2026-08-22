-- AlterEnum
ALTER TYPE "LedgerTxnType" ADD VALUE 'AWARD';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'NEW_AWARD';

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "awardCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "awardNetTotal" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN     "awardsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "PostAward" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "awardKey" TEXT NOT NULL,
    "amountPaid" DECIMAL(18,2) NOT NULL,
    "fee" DECIMAL(18,2) NOT NULL,
    "net" DECIMAL(18,2) NOT NULL,
    "message" VARCHAR(280),
    "isPrivate" BOOLEAN NOT NULL DEFAULT false,
    "ledgerTxnId" TEXT,
    "removedAt" TIMESTAMP(3),
    "removedById" TEXT,
    "refundedAt" TIMESTAMP(3),
    "refundLedgerTxnId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostAward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PostAward_ledgerTxnId_key" ON "PostAward"("ledgerTxnId");

-- CreateIndex
CREATE INDEX "PostAward_postId_removedAt_idx" ON "PostAward"("postId", "removedAt");

-- CreateIndex
CREATE INDEX "PostAward_userId_idx" ON "PostAward"("userId");

-- CreateIndex
CREATE INDEX "PostAward_authorId_idx" ON "PostAward"("authorId");

-- CreateIndex
CREATE INDEX "PostAward_removedAt_createdAt_idx" ON "PostAward"("removedAt", "createdAt");

-- AddForeignKey
ALTER TABLE "PostAward" ADD CONSTRAINT "PostAward_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostAward" ADD CONSTRAINT "PostAward_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostAward" ADD CONSTRAINT "PostAward_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
