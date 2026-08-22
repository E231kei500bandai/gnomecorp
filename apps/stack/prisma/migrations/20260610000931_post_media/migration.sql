-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN     "postMediaEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "PostMedia" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "removedAt" TIMESTAMP(3),
    "removedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostMedia_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostMedia_postId_idx" ON "PostMedia"("postId");

-- CreateIndex
CREATE INDEX "PostMedia_removedAt_createdAt_idx" ON "PostMedia"("removedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PostMedia_kind_createdAt_idx" ON "PostMedia"("kind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PostMedia_postId_url_key" ON "PostMedia"("postId", "url");

-- AddForeignKey
ALTER TABLE "PostMedia" ADD CONSTRAINT "PostMedia_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
