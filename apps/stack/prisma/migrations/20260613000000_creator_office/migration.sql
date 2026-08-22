-- Creator office (Phase 6D): owner-pinned post + draft preview links

ALTER TABLE "Publication" ADD COLUMN "pinnedPostId" TEXT;

ALTER TABLE "Post" ADD COLUMN "previewToken" TEXT;
CREATE UNIQUE INDEX "Post_previewToken_key" ON "Post"("previewToken");
