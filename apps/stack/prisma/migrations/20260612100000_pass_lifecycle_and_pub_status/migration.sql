-- Pass lifecycle visibility + publication status notifications (Phase 6A)

-- New notification types
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PASS_EXPIRED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PUBLICATION_STATUS';

-- At-most-once marker for the worker's pass-expired notice
ALTER TABLE "Pass" ADD COLUMN "lapseNotifiedAt" TIMESTAMP(3);

CREATE INDEX "Pass_lapseNotifiedAt_expiresAt_idx" ON "Pass"("lapseNotifiedAt", "expiresAt");
