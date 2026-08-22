-- Restatement attribution and owner overrides.
--
-- The classifier rewrites class, subclass and ruleKey in place, and the only record is
-- a JobRun result the next no-op run overwrites. Between two commits in July operating
-- revenue moved by 8,376,142.17 and nothing in the database could say which rows moved.

CREATE TABLE "WhisperClassEvent" (
    "id" TEXT NOT NULL,
    "accountId" INTEGER NOT NULL,
    "postingId" BIGINT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "fromVersion" INTEGER NOT NULL,
    "toVersion" INTEGER NOT NULL,
    "fromClass" TEXT,
    "toClass" TEXT NOT NULL,
    "fromSubclass" TEXT,
    "toSubclass" TEXT,
    "fromRuleKey" TEXT,
    "toRuleKey" TEXT,
    "fromTradeKind" TEXT,
    "toTradeKind" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "source" TEXT NOT NULL,

    CONSTRAINT "WhisperClassEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhisperClassEvent_accountId_postingId_toVersion_key" ON "WhisperClassEvent"("accountId", "postingId", "toVersion");
CREATE INDEX "WhisperClassEvent_at_idx" ON "WhisperClassEvent"("at");
CREATE INDEX "WhisperClassEvent_toVersion_idx" ON "WhisperClassEvent"("toVersion");

CREATE TABLE "WhisperClassVersion" (
    "version" INTEGER NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL,
    "buildId" TEXT,
    "gitSha" TEXT,
    "rowsScanned" INTEGER NOT NULL DEFAULT 0,
    "rowsChanged" INTEGER NOT NULL DEFAULT 0,
    "transitions" JSONB,
    "notes" TEXT,

    CONSTRAINT "WhisperClassVersion_pkey" PRIMARY KEY ("version")
);

-- Keyed on VERSION rather than a calendar date: a definition change is invisible to
-- any date-keyed snapshot, because June's number moving is not a June event.
CREATE TABLE "WhisperMeasureSnapshot" (
    "id" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "measureId" TEXT NOT NULL,
    "measureVersion" INTEGER NOT NULL,
    "classVersion" INTEGER NOT NULL,
    "facetHash" TEXT NOT NULL,
    "value" DECIMAL(24,6) NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhisperMeasureSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhisperMeasureSnapshot_key" ON "WhisperMeasureSnapshot"("periodKey", "measureId", "measureVersion", "classVersion", "facetHash");
CREATE INDEX "WhisperMeasureSnapshot_periodKey_idx" ON "WhisperMeasureSnapshot"("periodKey");

-- Keyed on the FACT key. Never WhisperTxn.id, a cuid on a rebuildable mirror, and
-- never txnId, which is duplicated across the two legs of an intra-estate transfer.
CREATE TABLE "WhisperTxnOverride" (
    "id" TEXT NOT NULL,
    "accountId" INTEGER NOT NULL,
    "postingId" BIGINT NOT NULL,
    "class" TEXT,
    "subclass" TEXT,
    "entityKey" TEXT,
    "reason" TEXT NOT NULL,
    "actorUuid" TEXT,
    "supersededClass" TEXT,
    "supersededRuleKey" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperTxnOverride_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhisperTxnOverride_accountId_postingId_key" ON "WhisperTxnOverride"("accountId", "postingId");
