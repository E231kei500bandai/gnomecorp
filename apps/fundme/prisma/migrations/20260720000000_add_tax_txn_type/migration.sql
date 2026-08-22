-- AlterEnum
-- Adds a single value, so it is safe on every supported PostgreSQL version.
-- TAX records the recurring server balance tax apportioned pro-rata across held funds
-- (each held account -share, EXTERNAL +tax; see src/server/ingest.ts apportionBalanceTax).
-- The split is claims-internal, so the reconcile invariant is unaffected.
ALTER TYPE "LedgerTxnType" ADD VALUE 'TAX';
