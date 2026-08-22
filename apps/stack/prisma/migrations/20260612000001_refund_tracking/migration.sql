-- Admin discretionary refunds (promised by the Terms; tooling added 2026-06-12).
-- Additive: track when a purchase was reversed and by which ADJUSTMENT ledger txn.

ALTER TABLE "PostUnlock"
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ADD COLUMN "refundLedgerTxnId" TEXT;

ALTER TABLE "Pass"
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ADD COLUMN "refundLedgerTxnId" TEXT;

ALTER TABLE "SubscriptionCharge"
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ADD COLUMN "refundLedgerTxnId" TEXT;
