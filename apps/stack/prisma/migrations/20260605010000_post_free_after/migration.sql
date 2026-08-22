-- AlterTable: timed early-access paywall (null = stays paid; once now >= freeAfter the post is free for all)
ALTER TABLE "Post" ADD COLUMN "freeAfter" TIMESTAMP(3);
