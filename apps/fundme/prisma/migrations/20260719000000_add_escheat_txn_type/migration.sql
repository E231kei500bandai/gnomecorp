-- AlterEnum
-- Adds a single value, so it is safe on every supported PostgreSQL version.
-- ESCHEAT reclassifies abandoned CAMPAIGN escrow to the owner's USER wallet; it is
-- a purely internal move (never touches EXTERNAL), so reconciliation is unaffected.
ALTER TYPE "LedgerTxnType" ADD VALUE 'ESCHEAT';
