-- The Desk: saved questions, the since-last-look watermark, and named sets.
--
-- WhisperSeen is keyed on a per-account postingId high-water mark rather than a
-- timestamp. postingId order and settledAt order agree with zero inversions across the
-- corpus, and a timestamp cursor is wrong the moment a backfill lands: rows arrive
-- carrying old settledAt values and would be silently skipped.

CREATE TABLE "WhisperView" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "query" JSONB NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "sortIndex" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhisperView_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WhisperView_pinned_sortIndex_idx" ON "WhisperView"("pinned", "sortIndex");

CREATE TABLE "WhisperSeen" (
    "scope" TEXT NOT NULL,
    "watermark" JSONB NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,
    "seenBy" TEXT NOT NULL,

    CONSTRAINT "WhisperSeen_pkey" PRIMARY KEY ("scope")
);

CREATE TABLE "WhisperSet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "keys" TEXT[],
    "createdFrom" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhisperSet_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhisperSet_name_key" ON "WhisperSet"("name");
