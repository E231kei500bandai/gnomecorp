-- Admin "AI slop" moderation flag on posts and publications (null = not flagged).
ALTER TABLE "Post" ADD COLUMN "aiFlaggedAt" TIMESTAMP(3);
ALTER TABLE "Publication" ADD COLUMN "aiFlaggedAt" TIMESTAMP(3);
