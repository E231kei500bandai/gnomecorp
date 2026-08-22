-- CreateTable
CREATE TABLE "FirmPayout" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "toFirm" TEXT NOT NULL,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "ledgerTxnId" TEXT,
    "dcapiTxnId" BIGINT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FirmPayout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FirmPayout_idempotencyKey_key" ON "FirmPayout"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "FirmPayout_ledgerTxnId_key" ON "FirmPayout"("ledgerTxnId");

-- CreateIndex
CREATE INDEX "FirmPayout_userId_idx" ON "FirmPayout"("userId");

-- CreateIndex
CREATE INDEX "FirmPayout_status_idx" ON "FirmPayout"("status");
