-- MoneyOp: FAILED is terminal, so an admin can acknowledge a reviewed FAILED op
-- to clear it from the actionable queue. Re-drive resets the acknowledgment.
ALTER TABLE "MoneyOp" ADD COLUMN "acknowledgedAt" TIMESTAMP(3),
ADD COLUMN "acknowledgedBy" TEXT;
