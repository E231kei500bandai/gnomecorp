-- Accounting classification overlay for ledger transactions (expense vs
-- distribution coding of manual firm outflows). One row per LedgerTxn.
CREATE TABLE "TxnCategory" (
    "id" TEXT NOT NULL,
    "txnId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TxnCategory_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TxnCategory_txnId_key" ON "TxnCategory"("txnId");
