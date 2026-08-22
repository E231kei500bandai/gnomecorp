-- Switch the annual subscription interval to weekly: only weekly + monthly remain.

-- Rename the enum value in place (preserves existing rows that reference it).
ALTER TYPE "SubInterval" RENAME VALUE 'ANNUAL' TO 'WEEKLY';

-- Rename the tier's annual price column to weekly...
ALTER TABLE "SubscriptionTier" RENAME COLUMN "annualPrice" TO "weeklyPrice";
-- ...and clear old annual amounts: an annual figure is not a valid weekly price,
-- so creators set a deliberate weekly price (monthly prices are untouched).
UPDATE "SubscriptionTier" SET "weeklyPrice" = NULL;

-- Any subscription that was annual now reads as 'WEEKLY' but still has a year-long
-- current period and an annual locked price. Let those ride out their paid period,
-- but stop auto-renew so we never charge an annual amount on a weekly cadence.
-- A real weekly subscription's period ends within ~7 days, so this only affects
-- converted annual subscriptions (a no-op when none exist).
UPDATE "Subscription"
SET "autoRenew" = false
WHERE "interval" = 'WEEKLY' AND "currentPeriodEnd" > now() + interval '35 days';
