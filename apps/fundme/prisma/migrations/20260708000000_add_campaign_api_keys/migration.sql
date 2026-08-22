-- Campaign-scoped API keys for the owner backer-recognition API (/api/v1).
CREATE TYPE "ApiKeyStatus" AS ENUM ('ACTIVE', 'REVOKED');

CREATE TABLE "CampaignApiKey" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" VARCHAR(60),
    "status" "ApiKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignApiKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CampaignApiKey_tokenId_key" ON "CampaignApiKey"("tokenId");
CREATE INDEX "CampaignApiKey_campaignId_idx" ON "CampaignApiKey"("campaignId");

ALTER TABLE "CampaignApiKey" ADD CONSTRAINT "CampaignApiKey_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
