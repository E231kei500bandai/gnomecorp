-- Pass-through custody: the USER-wallet hold clock for the hourly auto-return sweep.

ALTER TABLE "LedgerAccount" ADD COLUMN "fundsHeldSince" TIMESTAMP(3);
CREATE INDEX "LedgerAccount_type_fundsHeldSince_idx" ON "LedgerAccount"("type", "fundsHeldSince");

-- Backfill: existing USER wallets holding funds start their hold clock now, so legacy balances
-- are returned within the hold window after deploy. Bounded per-cycle sweep batches spread the
-- one-time drain (see src/worker/poller.ts).
UPDATE "LedgerAccount" SET "fundsHeldSince" = CURRENT_TIMESTAMP WHERE "type" = 'USER' AND "balance" > 0;
