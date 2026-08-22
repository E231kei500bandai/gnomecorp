-- P0 money-correctness batch (2026-06-12), all additive:
-- 1. Subscription lapse notifications get their own types.
-- 2. Scheduled plan changes (downgrade / interval switch) wait on the subscription
--    until the next renewal instead of taking effect instantly at the old price.

ALTER TYPE "NotificationType" ADD VALUE 'SUBSCRIPTION_PAST_DUE';
ALTER TYPE "NotificationType" ADD VALUE 'SUBSCRIPTION_EXPIRED';

ALTER TABLE "Subscription"
  ADD COLUMN "pendingTierId" TEXT,
  ADD COLUMN "pendingInterval" "SubInterval",
  ADD COLUMN "pendingPriceAmount" DECIMAL(18,2);
