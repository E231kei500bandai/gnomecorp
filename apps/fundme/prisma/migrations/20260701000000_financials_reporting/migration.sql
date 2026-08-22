-- Financial reporting uplift: period-scoped, self-proving statements from the ledger.
-- Adds denormalized posting timestamp + a monotonic sequence (deterministic as-of
-- ordering), an AuditLog target index (dossiers), and the Reconciliation / ReportPack
-- tables. Backfills existing LedgerPosting rows from their parent txn.

-- 1. LedgerPosting.createdAt: denormalized from the parent txn so period/as-of
--    queries never need the join. Backfill existing rows to the TXN instant (not now()).
ALTER TABLE "LedgerPosting" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "LedgerPosting" p SET "createdAt" = t."createdAt"
  FROM "LedgerTxn" t WHERE t.id = p."txnId";

-- 2. LedgerPosting.seq: monotonic insertion order, the intra-timestamp tiebreak for
--    as-of reconstruction. Added nullable, backfilled deterministically by
--    (createdAt, txnId, id), then converted to a DB-assigned BIGSERIAL sequence
--    (named to match Prisma's autoincrement() convention).
ALTER TABLE "LedgerPosting" ADD COLUMN "seq" BIGINT;
WITH ordered AS (
  SELECT id, row_number() OVER (ORDER BY "createdAt", "txnId", id) AS rn
  FROM "LedgerPosting"
)
UPDATE "LedgerPosting" p SET "seq" = o.rn FROM ordered o WHERE o.id = p.id;

CREATE SEQUENCE "LedgerPosting_seq_seq" OWNED BY "LedgerPosting"."seq";
SELECT setval('"LedgerPosting_seq_seq"', COALESCE((SELECT MAX("seq") FROM "LedgerPosting"), 0) + 1, false);
ALTER TABLE "LedgerPosting" ALTER COLUMN "seq" SET DEFAULT nextval('"LedgerPosting_seq_seq"');
ALTER TABLE "LedgerPosting" ALTER COLUMN "seq" SET NOT NULL;

CREATE UNIQUE INDEX "LedgerPosting_seq_key" ON "LedgerPosting"("seq");
CREATE INDEX "LedgerPosting_accountId_createdAt_idx" ON "LedgerPosting"("accountId", "createdAt");

-- 3. AuditLog: index target columns for per-subject dossier / investigation lookups.
CREATE INDEX "AuditLog_targetType_targetId_idx" ON "AuditLog"("targetType", "targetId");

-- 4. Reconciliation: persisted month-end snapshots of the live custodial reconcile.
CREATE TABLE "Reconciliation" (
    "id" TEXT NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL,
    "realFirmBalance" DECIMAL(18,2) NOT NULL,
    "internalClaims" DECIMAL(18,2) NOT NULL,
    "inFlight" DECIMAL(18,2) NOT NULL,
    "expected" DECIMAL(18,2) NOT NULL,
    "drift" DECIMAL(18,2) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "byType" JSONB,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Reconciliation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Reconciliation_asOf_idx" ON "Reconciliation"("asOf");

-- 5. ReportPack: frozen, hashed, immutable financial report packs per period.
CREATE TABLE "ReportPack" (
    "id" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "contentHash" TEXT NOT NULL,
    "statements" JSONB NOT NULL,
    "generatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReportPack_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ReportPack_periodKey_idx" ON "ReportPack"("periodKey");
CREATE INDEX "ReportPack_kind_idx" ON "ReportPack"("kind");
