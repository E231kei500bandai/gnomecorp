-- Admin toggle for whether a publisher is offered to advertisers in the campaign
-- builder. Defaults true (offered). Turning it off hides the publisher from new
-- campaigns only; existing campaigns keep serving and paying out. Additive.
ALTER TABLE "Publisher" ADD COLUMN "listedForCampaigns" BOOLEAN NOT NULL DEFAULT true;
