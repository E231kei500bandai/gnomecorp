-- Firm treasury cash as an observation.
--
-- Cash only. No derived own-funds column: the claim-type split arrives from each
-- site's own ledger and is empty on every backfilled day, so a column computed from
-- it would assert a split nobody measured.

CREATE TABLE "WhisperFirmDay" (
    "accountId" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "treasuryCash" DECIMAL(18,2) NOT NULL,
    "label" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperFirmDay_pkey" PRIMARY KEY ("accountId", "day")
);

CREATE INDEX "WhisperFirmDay_day_idx" ON "WhisperFirmDay"("day");
