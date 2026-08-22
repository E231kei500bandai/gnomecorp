-- The competitive frame, per-sign change history, and selling eras.
--
-- Upstream's Item.minBuyPrice is computed over every shop including ours, so a
-- "cheapest seller" badge against it is a tautology wherever we are the only seller.
-- WhisperCompetitorDay stores the frame with our own shop ids removed before
-- aggregation, and our own posted prices beside it so rank is computed here.

CREATE TABLE "WhisperCompetitorDay" (
    "itemKey" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "competingShops" INTEGER NOT NULL DEFAULT 0,
    "cheapestBuy" DECIMAL(18,2),
    "bestSell" DECIMAL(18,2),
    "ourBuy" DECIMAL(18,2),
    "ourSell" DECIMAL(18,2),
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperCompetitorDay_pkey" PRIMARY KEY ("itemKey", "day")
);

CREATE INDEX "WhisperCompetitorDay_day_idx" ON "WhisperCompetitorDay"("day");

CREATE TABLE "WhisperSignEvent" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "buyPrice" DECIMAL(18,2),
    "sellPrice" DECIMAL(18,2),
    "currentStock" INTEGER,
    "active" BOOLEAN NOT NULL,
    "changeKind" TEXT NOT NULL,
    "listingId" TEXT,

    CONSTRAINT "WhisperSignEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WhisperSignEvent_shopId_capturedAt_idx" ON "WhisperSignEvent"("shopId", "capturedAt");
CREATE INDEX "WhisperSignEvent_capturedAt_idx" ON "WhisperSignEvent"("capturedAt");

CREATE TABLE "WhisperListing" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "itemKey" TEXT,
    "material" TEXT,
    "itemName" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closeReason" TEXT,
    "origin" TEXT,

    CONSTRAINT "WhisperListing_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WhisperListing_shopId_openedAt_idx" ON "WhisperListing"("shopId", "openedAt");
CREATE INDEX "WhisperListing_itemKey_idx" ON "WhisperListing"("itemKey");
