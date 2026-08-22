-- Inbound estate transfer credit (cross-site money-in), idempotent per key.
CREATE TABLE "MoneyCredit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "ledgerTxnId" TEXT,
    "ref" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MoneyCredit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MoneyCredit_idempotencyKey_key" ON "MoneyCredit"("idempotencyKey");
CREATE INDEX "MoneyCredit_userId_idx" ON "MoneyCredit"("userId");
