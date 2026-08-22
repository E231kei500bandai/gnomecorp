-- Admin suite foundation: owner role, worker heartbeats, kill switches, admin
-- queue columns, serving-health / reconcile-snapshot / ingest-quarantine tables.

-- Role: add the owner tier. A value added by ALTER TYPE cannot be used later in
-- the same transaction, so nothing below references 'SUPER_ADMIN'.
ALTER TYPE "Role" ADD VALUE 'SUPER_ADMIN';

-- Campaign: admin hold + the advertiser-facing reason (reviewNote stays admin-facing).
ALTER TABLE "Campaign" ADD COLUMN "adminHold" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "holdReason" TEXT;

-- MoneyOp: authoritative cross-site destination + attempt telemetry for the admin queue.
ALTER TABLE "MoneyOp" ADD COLUMN "toSite" TEXT,
ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lastAttemptAt" TIMESTAMP(3);

-- Backfill toSite for existing cross-site ops from the display label.
UPDATE "MoneyOp" SET "toSite" = CASE "toLabel"
  WHEN 'GnomeFundMe' THEN 'FUNDME'
  WHEN 'GnomeStack' THEN 'STACK'
END
WHERE "kind" = 'cross_site';

-- PublisherEarning: accruals bucket per UTC day so the payout delay can gate whole
-- day buckets. Existing rows land in the current UTC day, then the unique widens.
ALTER TABLE "PublisherEarning" ADD COLUMN "dayKey" TEXT;
UPDATE "PublisherEarning" SET "dayKey" = to_char(now() at time zone 'utc', 'YYYY-MM-DD');
ALTER TABLE "PublisherEarning" ALTER COLUMN "dayKey" SET NOT NULL;
DROP INDEX "PublisherEarning_publisherId_campaignId_key";
CREATE UNIQUE INDEX "PublisherEarning_publisherId_campaignId_dayKey_key" ON "PublisherEarning"("publisherId", "campaignId", "dayKey");

-- Worker heartbeats: one row per scheduled job.
CREATE TABLE "JobRun" (
    "name" TEXT NOT NULL,
    "lastStartedAt" TIMESTAMP(3) NOT NULL,
    "lastFinishedAt" TIMESTAMP(3),
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "lastError" TEXT,
    "lastResult" JSONB,
    "runs" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("name")
);

-- Admin kill switches + small runtime config.
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- Point-in-time output of the ads reconcile pass (solvency + drift history).
CREATE TABLE "AdReconcileSnapshot" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "solvent" BOOLEAN NOT NULL,
    "driftCount" INTEGER NOT NULL,
    "float" DECIMAL(18,2) NOT NULL,
    "advertiserCredit" DECIMAL(18,2) NOT NULL,
    "publisherLiability" DECIMAL(18,3) NOT NULL,
    "pendingWithdrawals" DECIMAL(18,2) NOT NULL,
    "pendingPayouts" DECIMAL(18,3) NOT NULL,
    "surplus" DECIMAL(18,3) NOT NULL,
    "detail" JSONB,
    CONSTRAINT "AdReconcileSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AdReconcileSnapshot_at_idx" ON "AdReconcileSnapshot"("at");

-- Per-publisher/zone/day serving-health counters.
CREATE TABLE "AdServeDay" (
    "publisherId" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "paidFills" INTEGER NOT NULL DEFAULT 0,
    "houseFills" INTEGER NOT NULL DEFAULT 0,
    "noFills" INTEGER NOT NULL DEFAULT 0,
    "beaconRejects" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "AdServeDay_pkey" PRIMARY KEY ("publisherId", "zone", "day")
);

-- Ingest quarantine: un-appliable postings park here instead of wedging the cursor.
CREATE TABLE "AdIngestQuarantine" (
    "id" TEXT NOT NULL,
    "postingId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "error" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "note" TEXT,
    CONSTRAINT "AdIngestQuarantine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdIngestQuarantine_postingId_key" ON "AdIngestQuarantine"("postingId");

-- Zone serving recency for the publisher embed-health chip.
ALTER TABLE "Zone" ADD COLUMN "lastServedAt" TIMESTAMP(3);

-- Unmatched deposits become resolvable (apply-to-identity or resolve-with-note).
ALTER TABLE "AdUnmatchedDeposit" ADD COLUMN "resolvedAt" TIMESTAMP(3),
ADD COLUMN "resolvedBy" TEXT,
ADD COLUMN "resolution" TEXT;

-- CreativeKind is dead: the banner model dropped its column in 20260703170000.
DROP TYPE "CreativeKind";
