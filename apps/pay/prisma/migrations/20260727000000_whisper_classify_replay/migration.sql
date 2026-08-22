-- Make classification replayable, and give it somewhere to put refinement.
--
-- WhisperTxn is a rebuildable read-only mirror; this touches no ledger and moves no
-- money. Idempotent. Adds columns only, changes no existing value.
--
-- WHY: classification was frozen at insert (sync.ts classifies inside createMany
-- behind the lastTxnId cursor), so every rule change needed a migration that
-- re-implemented the TypeScript predicates in SQL. That has already drifted once:
-- two opening-balance imports on the same day, same plugin, both matching the
-- capital predicate, sit in different classes because classify.ts evaluates the
-- estate-name rule before the capital rule while the earlier reclass migration ran
-- them the other way and scoped its UPDATE to the transfer classes.
--
-- classVersion defaults to 0 so every existing row is below the current version and
-- the replay job picks the whole table up on its first pass. The first pass is
-- gated on producing a ZERO-row diff against the classes stored today, which is
-- achievable only because prod is currently self-consistent with classify.ts. That
-- seed is the baseline every later rule change is measured against.

ALTER TABLE "WhisperTxn" ADD COLUMN IF NOT EXISTS "subclass"     TEXT;
ALTER TABLE "WhisperTxn" ADD COLUMN IF NOT EXISTS "ruleKey"      TEXT;
ALTER TABLE "WhisperTxn" ADD COLUMN IF NOT EXISTS "classVersion" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "WhisperTxn_subclass_settledAt_idx" ON "WhisperTxn"("subclass", "settledAt");
CREATE INDEX IF NOT EXISTS "WhisperTxn_classVersion_idx" ON "WhisperTxn"("classVersion");
