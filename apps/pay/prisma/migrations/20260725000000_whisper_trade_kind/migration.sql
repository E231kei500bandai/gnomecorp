-- Split the goods business four ways, and give JobRun a real freshness signal.
--
-- WhisperTxn is a rebuildable read-only mirror; this touches no ledger and moves no
-- money. Classification is frozen at insert (sync.ts createMany behind the lastTxnId
-- cursor), so a classifier change reclassifies nothing without a backfill. Idempotent.
--
-- WHY: the Trade page reported soldRevenue - boughtSpend as one "Trade margin", which
-- over the live window is -848,127.20. That merges two unrelated businesses. The
-- ChestShop sign owner is always party B in both memo grammars, so the memo verb plus
-- the amount sign says which side of which sign we were on, with no name list needed:
--
--   bought-from + credit -> SHOP_SALE    a customer bought at our sign
--   sold-to     + debit  -> SHOP_INTAKE  our buy sign paid a player
--   bought-from + debit  -> PROCUREMENT  we bought at someone else's shop
--   sold-to     + credit -> LIQUIDATION  we sold into someone else's buy sign
--
-- Measured on prod at write time: SHOP_SALE 10139 / +1,353,072.70, SHOP_INTAKE 4401 /
-- -1,436,483.99, PROCUREMENT 4867 / -1,694,555.84, LIQUIDATION 154 / +929,839.93, with
-- zero fall-through. The desk is -83,411.29 and off-desk is -764,715.91.
--
-- Scoped to TRADE_SALE/TRADE_BUY. classify.ts diverts a ChestShop row to INTERNAL when
-- the sign-side party is an estate name; prod currently has 0 such rows, so nothing is
-- withheld from the desk. Should that ever fire, those rows stay tradeKind NULL and are
-- excluded from both totals by class, which is the correct treatment for estate-internal
-- movement.

ALTER TABLE "WhisperTxn" ADD COLUMN IF NOT EXISTS "tradeKind" TEXT;

CREATE INDEX IF NOT EXISTS "WhisperTxn_tradeKind_settledAt_idx"
  ON "WhisperTxn"("tradeKind", "settledAt");

-- Predicates mirror BOUGHT_RE / SOLD_RE in classify.ts so backfilled rows and new rows
-- agree. The lazy quantifiers there and the greedy ones here are equivalent for a match
-- test; only the capture groups would differ, and this statement captures nothing.
UPDATE "WhisperTxn"
SET "tradeKind" = CASE
  WHEN memo ~ '^(.+) bought x[0-9]+ (.+) from (.+)$' AND amount > 0 THEN 'SHOP_SALE'
  WHEN memo ~ '^(.+) bought x[0-9]+ (.+) from (.+)$' AND amount < 0 THEN 'PROCUREMENT'
  WHEN memo ~ '^(.+) sold x[0-9]+ (.+) to (.+)$'     AND amount < 0 THEN 'SHOP_INTAKE'
  WHEN memo ~ '^(.+) sold x[0-9]+ (.+) to (.+)$'     AND amount > 0 THEN 'LIQUIDATION'
  ELSE NULL
END
WHERE "class" IN ('TRADE_SALE', 'TRADE_BUY');

-- JobRun.lastFinishedAt is written on failures too, so a job failing every 5 minutes
-- renders a 5-minute-old timestamp and reads as fresh. Seed the new column from the
-- last finish only where that finish succeeded, so the freshness line starts honest.
ALTER TABLE "JobRun" ADD COLUMN IF NOT EXISTS "lastSuccessAt" TIMESTAMP(3);

UPDATE "JobRun"
SET "lastSuccessAt" = "lastFinishedAt"
WHERE "lastSuccessAt" IS NULL AND "ok" = true AND "lastFinishedAt" IS NOT NULL;
