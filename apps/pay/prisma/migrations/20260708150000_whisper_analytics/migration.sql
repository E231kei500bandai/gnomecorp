-- GnomeWhisper analytics tables: read-only mirrors + detection output. No
-- existing table is touched; everything is additive and inert until the
-- WHISPER_ENABLED flag and WHISPER_ACCOUNTS_JSON registry are set.

-- CreateTable
CREATE TABLE "WhisperAccount" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "accountId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "lastTxnId" BIGINT NOT NULL DEFAULT 0,
    "cachedBalance" DECIMAL(18,2),
    "balanceAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhisperTxn" (
    "id" TEXT NOT NULL,
    "accountId" INTEGER NOT NULL,
    "postingId" BIGINT NOT NULL,
    "txnId" BIGINT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "memo" TEXT,
    "settledAt" TIMESTAMP(3) NOT NULL,
    "initiatorUuid" TEXT,
    "pluginSystem" TEXT,
    "class" TEXT NOT NULL,
    "counterparty" TEXT,
    "counterpartyUuid" TEXT,
    "itemName" TEXT,
    "qty" INTEGER,
    "unitPrice" DECIMAL(18,6),

    CONSTRAINT "WhisperTxn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhisperSiteDay" (
    "id" TEXT NOT NULL,
    "site" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "flows" JSONB NOT NULL,
    "balancesByType" JSONB NOT NULL,
    "inFlight" DECIMAL(18,2) NOT NULL,
    "revenue" DECIMAL(18,2) NOT NULL,
    "payers" INTEGER NOT NULL DEFAULT 0,
    "detail" JSONB,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperSiteDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhisperMarketDay" (
    "id" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "avgUnitPrice" DECIMAL(18,6),
    "totalQuantity" BIGINT NOT NULL DEFAULT 0,
    "totalVolume" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "sales" BIGINT NOT NULL DEFAULT 0,
    "bestBuy" DECIMAL(18,2),
    "bestSell" DECIMAL(18,2),
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperMarketDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhisperRecurring" (
    "id" TEXT NOT NULL,
    "accountLabel" TEXT NOT NULL,
    "counterparty" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "medianAmount" DECIMAL(18,2) NOT NULL,
    "periodDays" DECIMAL(6,2) NOT NULL,
    "occurrences" INTEGER NOT NULL,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,
    "nextExpected" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "detail" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperRecurring_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhisperAccount_label_key" ON "WhisperAccount"("label");

-- CreateIndex
CREATE UNIQUE INDEX "WhisperAccount_accountId_key" ON "WhisperAccount"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "WhisperTxn_accountId_postingId_key" ON "WhisperTxn"("accountId", "postingId");

-- CreateIndex
CREATE INDEX "WhisperTxn_accountId_settledAt_idx" ON "WhisperTxn"("accountId", "settledAt");

-- CreateIndex
CREATE INDEX "WhisperTxn_class_settledAt_idx" ON "WhisperTxn"("class", "settledAt");

-- CreateIndex
CREATE INDEX "WhisperTxn_counterparty_idx" ON "WhisperTxn"("counterparty");

-- CreateIndex
CREATE INDEX "WhisperTxn_itemName_idx" ON "WhisperTxn"("itemName");

-- CreateIndex
CREATE UNIQUE INDEX "WhisperSiteDay_site_day_key" ON "WhisperSiteDay"("site", "day");

-- CreateIndex
CREATE INDEX "WhisperSiteDay_day_idx" ON "WhisperSiteDay"("day");

-- CreateIndex
CREATE UNIQUE INDEX "WhisperMarketDay_itemKey_day_key" ON "WhisperMarketDay"("itemKey", "day");

-- CreateIndex
CREATE INDEX "WhisperMarketDay_day_idx" ON "WhisperMarketDay"("day");

-- CreateIndex
CREATE INDEX "WhisperRecurring_status_idx" ON "WhisperRecurring"("status");

-- CreateIndex
CREATE INDEX "WhisperRecurring_accountLabel_counterparty_idx" ON "WhisperRecurring"("accountLabel", "counterparty");

-- AddForeignKey
ALTER TABLE "WhisperTxn" ADD CONSTRAINT "WhisperTxn_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "WhisperAccount"("accountId") ON DELETE CASCADE ON UPDATE CASCADE;
