-- Per-reader preference to hide AI-slop-flagged content.
ALTER TABLE "User" ADD COLUMN "hideAiSlop" BOOLEAN NOT NULL DEFAULT false;
