-- Phase 2 (delivery + retention), all additive:
-- 1. Publications can announce new posts to a creator-configured Discord webhook.
-- 2. Creator-economy events get their own notification types.

ALTER TABLE "Publication" ADD COLUMN "discordWebhookUrl" TEXT;

ALTER TYPE "NotificationType" ADD VALUE 'TEAM_INVITE';
ALTER TYPE "NotificationType" ADD VALUE 'POST_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE 'POST_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE 'NEW_SALE';
