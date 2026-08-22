-- Balance history, the feed tie, and the smeared site-balance fix.
--
-- WhisperTxn and WhisperAccountDay are rebuildable read-only mirrors; this touches
-- no ledger and moves no money. Idempotent.
--
-- WHY: the estate had no balance history at all. WhisperAccount.cachedBalance is a
-- single scalar the 5-minute treasury sync overwrites, so no as-of position was
-- answerable and the wave 1 cash bridge could only ever decompose its own closing
-- figure. WhisperAccountDay accrues one closing balance per account per day, and
-- carries the DCAPI /balance read alongside the feed-derived sum so the two can
-- disagree. That disagreement is the only detector the estate has for a posting the
-- feed never delivered, or delivered twice.

CREATE TABLE IF NOT EXISTS "WhisperAccountDay" (
  "id"                 TEXT NOT NULL,
  "accountId"          INTEGER NOT NULL,
  "day"                TEXT NOT NULL,
  "derivedClose"       DECIMAL(18,2) NOT NULL,
  "observedClose"      DECIMAL(18,2),
  "observedAt"         TIMESTAMP(3),
  "watermarkPostingId" BIGINT,
  "drift"              DECIMAL(18,2),
  "source"             TEXT NOT NULL,
  "updatedAt"          TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WhisperAccountDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WhisperAccountDay_accountId_day_key" ON "WhisperAccountDay"("accountId", "day");
CREATE INDEX IF NOT EXISTS "WhisperAccountDay_day_idx" ON "WhisperAccountDay"("day");
CREATE INDEX IF NOT EXISTS "WhisperAccountDay_accountId_day_idx" ON "WhisperAccountDay"("accountId", "day");

-- Backfill. Exact for the two registry accounts and needs no DCAPI call, because
-- SUM(WhisperTxn.amount) per account already reproduces cachedBalance to the cent,
-- with an implied opening of 0.00 (the earliest posting on each account is its own
-- treasury import event).
--
-- The spine is DENSE: a cross join of every account against every day from inception
-- to the latest posting, so a zero-movement day carries the prior close forward
-- rather than leaving a gap. GnomeCorp 104154 has postings on only 45 of 57 days,
-- and a sparse series would make the balance chart lie between them.
--
-- Every backfilled row is source = DERIVED with observedClose NULL. The closing
-- figure equalling cachedBalance is an ARITHMETIC IDENTITY here, not a proof: both
-- sides are the same sum. Only rows written forward by the sync carry an
-- independent observation, and only those can produce meaningful drift.
INSERT INTO "WhisperAccountDay" ("id", "accountId", "day", "derivedClose", "source", "updatedAt")
SELECT
  gen_random_uuid()::text,
  a."accountId",
  to_char(d.day, 'YYYY-MM-DD'),
  COALESCE((
    SELECT SUM(t.amount) FROM "WhisperTxn" t
    WHERE t."accountId" = a."accountId"
      AND t."settledAt" < (d.day + interval '1 day')
  ), 0),
  'DERIVED',
  now()
FROM "WhisperAccount" a
CROSS JOIN (
  SELECT generate_series(
    date_trunc('day', (SELECT MIN("settledAt") FROM "WhisperTxn")),
    date_trunc('day', (SELECT MAX("settledAt") FROM "WhisperTxn")),
    interval '1 day'
  ) AS day
) d
WHERE EXISTS (SELECT 1 FROM "WhisperTxn")
ON CONFLICT ("accountId", "day") DO NOTHING;

-- Site balance blob: record when it was actually observed, and stop pretending the
-- historical rows carry an as-of position. The sync wrote the live snapshot onto
-- every day in its 3-day re-request window, so a day row's blob was whatever the
-- balance happened to be on some later sync run.
ALTER TABLE "WhisperSiteDay" ADD COLUMN IF NOT EXISTS "balanceAt" TIMESTAMP(3);

-- Stamp only the newest day per site, which is the one the net position reads and
-- the only day where a live snapshot is defensible. syncedAt is the best available
-- observation time for it.
--
-- The older rows keep their smeared blob rather than being emptied. A NULL balanceAt
-- already says "nobody observed a balance on this day", which is the whole signal,
-- and clearing the column would destroy mirrored data to make a point a null already
-- makes. Every future reader must gate on balanceAt IS NOT NULL.
UPDATE "WhisperSiteDay" s
SET "balanceAt" = s."syncedAt"
WHERE s."day" = (SELECT MAX(x."day") FROM "WhisperSiteDay" x WHERE x."site" = s."site");
