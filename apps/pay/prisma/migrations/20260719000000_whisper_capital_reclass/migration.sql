-- Reclassify capital movements out of the CEO dashboard P&L.
--
-- The owner shuffling their own money was being stored as TRANSFER_IN/OUT and
-- counted as profit/loss. This double-counted a firm withdrawal as both GnomeCorp
-- spend and Personal revenue, and (in the 90d/180d windows) counted ~$5.7M of
-- GnomeStakes firm draws as "revenue". Predicates mirror classify.ts so new rows
-- and these backfilled ones agree. WhisperTxn is a rebuildable read-only mirror;
-- this touches no ledger and moves no money. Idempotent.

-- CAPITAL: firm capital in/out (business plugin, NOT "Business payment"), cash
-- <-> personal vault, and the opening-balance economy import.
UPDATE "WhisperTxn"
SET "class" = 'CAPITAL'
WHERE "class" IN ('TRANSFER_IN', 'TRANSFER_OUT')
  AND (
    ("pluginSystem" = 'BusinessPlugin' AND (memo ILIKE 'Business withdrawal%' OR memo ILIKE 'Business deposit%'))
    OR memo ILIKE 'Vault deposit%'
    OR memo ILIKE 'Vault withdraw%'
    OR ("pluginSystem" = 'TreasuryIngest' AND memo ~* '\yimport\y')
  );

-- INTERNAL: draws to/from GnomeStakes, an owner-run firm the estate-name list
-- missed (the same event as an already-INTERNAL GnomeFundMe/GnomeStack draw).
UPDATE "WhisperTxn"
SET "class" = 'INTERNAL'
WHERE "class" IN ('TRANSFER_IN', 'TRANSFER_OUT')
  AND memo ~* '\yGnomeStakes\y';
