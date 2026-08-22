-- Catch-up migration: Campaign.heldFromStatus (release restores the held-from
-- status) reached prod out-of-band during the 2026-07-08 uplift, so no
-- migration was ever recorded. IF NOT EXISTS makes this a no-op on prod and
-- real on any fresh database built from the migration history.
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "heldFromStatus" "CampaignStatus";
