-- Scheduling time + free-form tags on a post.
ALTER TABLE "Post" ADD COLUMN "scheduledFor" TIMESTAMP(3);
ALTER TABLE "Post" ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
