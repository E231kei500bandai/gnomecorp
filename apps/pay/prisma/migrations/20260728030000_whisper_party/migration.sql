-- Entity resolution.
--
-- The Treasury feed puts a memo fragment in the counterparty column whenever a
-- transfer was not a plain player-to-player send. On prod that is 124 of 1,143
-- distinct names, and every "GnomeFundMe withdrawal <cuid>" is a DIFFERENT
-- counterparty because the cuid is a payout id: one firm ranked as fifty parties.
--
-- partyKey collapses the shapes. eliminated marks money that never left the estate,
-- materialised on the row because every surface needs it and one that forgets it
-- double-counts.

ALTER TABLE "WhisperTxn" ADD COLUMN "partyKey" TEXT;
ALTER TABLE "WhisperTxn" ADD COLUMN "entityKey" TEXT;
ALTER TABLE "WhisperTxn" ADD COLUMN "eliminated" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "WhisperTxn_partyKey_idx" ON "WhisperTxn"("partyKey");
CREATE INDEX "WhisperTxn_eliminated_idx" ON "WhisperTxn"("eliminated");

CREATE TABLE "WhisperParty" (
    "partyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "displayNames" TEXT[],
    "resolvedUuid" TEXT,
    "resolvedAccountId" INTEGER,
    "resolvedAt" TIMESTAMP(3),
    "resolvedAtIngest" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "gross" DECIMAL(18,2) NOT NULL DEFAULT 0,

    CONSTRAINT "WhisperParty_pkey" PRIMARY KEY ("partyKey")
);

CREATE INDEX "WhisperParty_kind_idx" ON "WhisperParty"("kind");
CREATE INDEX "WhisperParty_resolvedAccountId_idx" ON "WhisperParty"("resolvedAccountId");
