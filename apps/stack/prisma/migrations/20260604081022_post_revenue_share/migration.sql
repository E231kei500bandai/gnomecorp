-- Per-post revenue-share override table (applies to a post's direct unlock sales only).
CREATE TABLE "PostRevenueShare" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pct" DECIMAL(5,2) NOT NULL,

    CONSTRAINT "PostRevenueShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostRevenueShare_postId_idx" ON "PostRevenueShare"("postId");

-- CreateIndex
CREATE UNIQUE INDEX "PostRevenueShare_postId_userId_key" ON "PostRevenueShare"("postId", "userId");

-- AddForeignKey
ALTER TABLE "PostRevenueShare" ADD CONSTRAINT "PostRevenueShare_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostRevenueShare" ADD CONSTRAINT "PostRevenueShare_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Money-adjacent guard (app also enforces 0..100 and Σ <= 100 per post)
ALTER TABLE "PostRevenueShare" ADD CONSTRAINT "PostRevenueShare_pct_check" CHECK ("pct" >= 0 AND "pct" <= 100);
