-- Content-only revision marker for the editor's stale-write guard.
-- updatedAt (@updatedAt) is bumped by view/like/comment counter writes, so a
-- guard comparing it false-positives on any post with traffic.
ALTER TABLE "Post" ADD COLUMN "revisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Post" SET "revisedAt" = "updatedAt";
