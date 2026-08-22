-- AlterTable
ALTER TABLE "User" ADD COLUMN     "contributionCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "featuredBadge" TEXT,
ADD COLUMN     "hideFromLeaderboard" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "nameColor" TEXT,
ADD COLUMN     "nameEffect" TEXT,
ADD COLUMN     "totalContributed" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "xp" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "User_hideFromLeaderboard_totalContributed_idx" ON "User"("hideFromLeaderboard", "totalContributed");

-- Backfill gamification stats from existing non-refunded contributions so current
-- givers start with correct XP, totals, and leaderboard standing. xp mirrors the
-- per-contribution rule xpForContribution(net) = max(1, round(net)) in src/lib/xp.ts.
UPDATE "User" u
SET "totalContributed" = s.t,
    "contributionCount" = s.c,
    "xp" = s.x
FROM (
  SELECT "contributorId" AS id,
         SUM("net") AS t,
         COUNT(*)::int AS c,
         SUM(GREATEST(1, ROUND("net")))::int AS x
  FROM "Contribution"
  WHERE "refundedAt" IS NULL
  GROUP BY "contributorId"
) s
WHERE u.id = s.id;
