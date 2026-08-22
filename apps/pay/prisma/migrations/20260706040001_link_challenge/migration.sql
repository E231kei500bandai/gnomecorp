-- First-party Minecraft linking on GnomePay: a unique micro-deposit challenge the
-- ad-deposit ingest matches (by the attested payer uuid + exact amount) to finalize
-- the canonical Identity link. Additive.
CREATE TABLE "LinkChallenge" (
    "id" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedMcUuid" TEXT,
    "resolvedMcName" TEXT,
    "txnId" BIGINT,
    "postingId" BIGINT,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LinkChallenge_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LinkChallenge_status_amount_idx" ON "LinkChallenge"("status", "amount");
CREATE INDEX "LinkChallenge_discordId_status_idx" ON "LinkChallenge"("discordId", "status");

-- At most one OPEN challenge per amount and per discord, enforced at the DB level (a
-- read-then-write amount pick cannot). Non-OPEN rows recycle the amount, so partial.
CREATE UNIQUE INDEX "LinkChallenge_open_amount_key" ON "LinkChallenge"("amount") WHERE "status" = 'OPEN';
CREATE UNIQUE INDEX "LinkChallenge_open_discord_key" ON "LinkChallenge"("discordId") WHERE "status" = 'OPEN';
