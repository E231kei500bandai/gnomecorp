-- Reading history reads PostView newest-first by user; the sibling Bookmark and
-- PostLike tables got this index in the reader_hub migration, PostView was missed.
CREATE INDEX "PostView_userId_createdAt_idx" ON "PostView"("userId", "createdAt");
