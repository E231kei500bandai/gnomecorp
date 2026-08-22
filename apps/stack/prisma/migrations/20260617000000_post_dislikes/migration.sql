-- Reactions gain a sign: PostLike.value is 1 (like) or -1 (dislike). Every existing
-- row is a like, so the default of 1 backfills them correctly. Post.dislikeCount
-- mirrors likeCount for the new down-vote (its visibility is gated in the app, not here).
ALTER TABLE "PostLike" ADD COLUMN "value" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Post" ADD COLUMN "dislikeCount" INTEGER NOT NULL DEFAULT 0;
