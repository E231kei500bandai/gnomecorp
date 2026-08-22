-- Advertiser ad-credit withdrawal outbox (GnomeBeacon -> the advertiser's account).
-- Additive; mirrors the PublisherPayout money-out pattern. No enum change (the ledger
-- rows use the existing ADJUST/REFUND kinds, distinguished by their ref).
CREATE TABLE "AdWithdrawal" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "toAccountId" INTEGER NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "memo" TEXT NOT NULL,
    "idemKey" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'QUEUED',
    "dcapiTxnId" BIGINT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    CONSTRAINT "AdWithdrawal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdWithdrawal_idemKey_key" ON "AdWithdrawal"("idemKey");
CREATE INDEX "AdWithdrawal_accountId_idx" ON "AdWithdrawal"("accountId");
CREATE INDEX "AdWithdrawal_status_idx" ON "AdWithdrawal"("status");

ALTER TABLE "AdWithdrawal" ADD CONSTRAINT "AdWithdrawal_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AdAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
