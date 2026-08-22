-- The item spine and the posted ladder.
--
-- WhisperItem exists so a blank market or sign cell is distinguishable from a zero:
-- each feed stamps its own seen-at, and an item no feed maps keeps a null variantKey
-- and renders unmapped rather than being merged into a neighbour.
--
-- WhisperSignDay stores TWO CLOCKS. observedAt is our read and stockAt is upstream's
-- own change instant; keeping them apart is what makes a stock delta datable to when
-- it happened rather than to when a crawl noticed.

CREATE TABLE "WhisperItem" (
    "itemKey" TEXT NOT NULL,
    "material" TEXT,
    "itemName" TEXT,
    "variantKey" TEXT,
    "sector" TEXT,
    "isGambling" BOOLEAN NOT NULL DEFAULT false,
    "firstTradedAt" TIMESTAMP(3),
    "lastTradedAt" TIMESTAMP(3),
    "tradeRows" INTEGER NOT NULL DEFAULT 0,
    "marketSeenAt" TIMESTAMP(3),
    "signSeenAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperItem_pkey" PRIMARY KEY ("itemKey")
);

CREATE INDEX "WhisperItem_lastTradedAt_idx" ON "WhisperItem"("lastTradedAt");
CREATE INDEX "WhisperItem_variantKey_idx" ON "WhisperItem"("variantKey");

CREATE TABLE "WhisperSignDay" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "itemKey" TEXT,
    "itemName" TEXT,
    "material" TEXT,
    "ownerName" TEXT,
    "world" TEXT,
    "x" INTEGER,
    "y" INTEGER,
    "z" INTEGER,
    "buyPrice" DECIMAL(18,2),
    "sellPrice" DECIMAL(18,2),
    "batchQty" INTEGER,
    "currentStock" INTEGER,
    "stackSize" INTEGER,
    "maxStockSeen" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "offMarket" BOOLEAN NOT NULL DEFAULT false,
    "adminShop" BOOLEAN NOT NULL DEFAULT false,
    "itemCustom" BOOLEAN NOT NULL DEFAULT false,
    "buySuppressed" BOOLEAN NOT NULL DEFAULT false,
    "suppressReason" TEXT,
    "passedOver" BOOLEAN NOT NULL DEFAULT false,
    "passedOverSell" BOOLEAN NOT NULL DEFAULT false,
    "lastPriceChangeAt" TIMESTAMP(3),
    "lastStockUpAt" TIMESTAMP(3),
    "lastStockDownAt" TIMESTAMP(3),
    "lastRealDepthAt" TIMESTAMP(3),
    "lastDrainedAt" TIMESTAMP(3),
    "stockAt" TIMESTAMP(3),
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperSignDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhisperSignDay_shopId_day_key" ON "WhisperSignDay"("shopId", "day");
CREATE INDEX "WhisperSignDay_day_idx" ON "WhisperSignDay"("day");
CREATE INDEX "WhisperSignDay_itemKey_day_idx" ON "WhisperSignDay"("itemKey", "day");
