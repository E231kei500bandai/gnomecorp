-- Estate money movement outbox. Additive; GnomePay stays non-custodial.
CREATE TABLE "MoneyOp" (
    "id" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "site" "Site" NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "toUuid" TEXT,
    "toFirm" TEXT,
    "toLabel" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MoneyOp_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MoneyOp_idempotencyKey_key" ON "MoneyOp"("idempotencyKey");
CREATE INDEX "MoneyOp_identityId_createdAt_idx" ON "MoneyOp"("identityId", "createdAt");
CREATE INDEX "MoneyOp_status_idx" ON "MoneyOp"("status");
