-- CreateEnum
CREATE TYPE "PublicationRole" AS ENUM ('OWNER', 'CO_OWNER', 'AUTHOR');

-- CreateEnum
CREATE TYPE "MemberStatus" AS ENUM ('INVITED', 'ACTIVE', 'REMOVED');

-- CreateTable
CREATE TABLE "PublicationMember" (
    "id" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "PublicationRole" NOT NULL DEFAULT 'AUTHOR',
    "revenueSharePct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "status" "MemberStatus" NOT NULL DEFAULT 'INVITED',
    "invitedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicationMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PublicationMember_userId_status_idx" ON "PublicationMember"("userId", "status");

-- CreateIndex
CREATE INDEX "PublicationMember_publicationId_status_idx" ON "PublicationMember"("publicationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PublicationMember_publicationId_userId_key" ON "PublicationMember"("publicationId", "userId");

-- AddForeignKey
ALTER TABLE "PublicationMember" ADD CONSTRAINT "PublicationMember_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "Publication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicationMember" ADD CONSTRAINT "PublicationMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicationMember" ADD CONSTRAINT "PublicationMember_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Money-adjacent guard (app also enforces 0..100 and Σ <= 100 per publication)
ALTER TABLE "PublicationMember" ADD CONSTRAINT "PublicationMember_revenueSharePct_check" CHECK ("revenueSharePct" >= 0 AND "revenueSharePct" <= 100);
