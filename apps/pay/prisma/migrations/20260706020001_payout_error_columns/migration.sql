-- The outbox records the last send error on a reserved-but-unsent payout/withdrawal.
ALTER TABLE "PublisherPayout" ADD COLUMN "error" TEXT;
ALTER TABLE "AdWithdrawal" ADD COLUMN "error" TEXT;
