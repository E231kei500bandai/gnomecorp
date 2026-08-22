-- Self-serve publisher onboarding: link a publisher to the applicant's identity,
-- capture their application note + admin review note + applied timestamp. All
-- additive and nullable, so existing (first-party) publishers are unaffected.
ALTER TABLE "Publisher" ADD COLUMN "ownerIdentityId" TEXT;
ALTER TABLE "Publisher" ADD COLUMN "contactNote" TEXT;
ALTER TABLE "Publisher" ADD COLUMN "reviewNote" TEXT;
ALTER TABLE "Publisher" ADD COLUMN "appliedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Publisher_ownerIdentityId_idx" ON "Publisher"("ownerIdentityId");

-- A declined application is terminal, distinct from an operational PAUSE, so it is
-- never routed through the admin reactivate path. (Not used in this transaction.)
ALTER TYPE "PublisherStatus" ADD VALUE IF NOT EXISTS 'REJECTED';
