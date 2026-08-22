-- Reader-configured Discord delivery: posts from subscribed/followed
-- publications announce to the reader's own webhook.
ALTER TABLE "User" ADD COLUMN "discordWebhookUrl" TEXT;
