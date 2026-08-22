-- CreateEnum
CREATE TYPE "PublisherKind" AS ENUM ('FIRST_PARTY', 'PARTNER');

-- CreateEnum
CREATE TYPE "PublisherStatus" AS ENUM ('PENDING', 'ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "PayoutKind" AS ENUM ('PLAYER', 'FIRM');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'PAUSED', 'REJECTED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "CreativeKind" AS ENUM ('NATIVE', 'IMAGE', 'VIDEO');

-- CreateEnum
CREATE TYPE "CreativeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AdLedgerKind" AS ENUM ('DEPOSIT', 'SPEND', 'REFUND', 'ADJUST');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'HELD');

-- CreateTable
CREATE TABLE "Publisher" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "PublisherKind" NOT NULL,
    "status" "PublisherStatus" NOT NULL DEFAULT 'PENDING',
    "payoutKind" "PayoutKind" NOT NULL,
    "payoutAccountId" INTEGER NOT NULL,
    "payoutRef" TEXT NOT NULL,
    "payoutDelayHours" INTEGER NOT NULL DEFAULT 0,
    "revShareBps" INTEGER NOT NULL DEFAULT 5000,
    "baseUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Publisher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublisherToken" (
    "id" TEXT NOT NULL,
    "publisherId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "PublisherToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Zone" (
    "id" TEXT NOT NULL,
    "publisherId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "formats" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Zone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdAccount" (
    "id" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "unflushedSpend" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdLedgerEntry" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" "AdLedgerKind" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "ref" TEXT,
    "balanceAfter" DECIMAL(18,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "publishers" TEXT[],
    "zones" TEXT[],
    "countries" TEXT[],
    "daypartStart" INTEGER,
    "daypartEnd" INTEGER,
    "fixedStart" INTEGER,
    "fixedEnd" INTEGER,
    "fixedTz" TEXT,
    "ctx" JSONB,
    "maxBid" DECIMAL(18,2) NOT NULL,
    "dailyBudget" DECIMAL(18,2),
    "totalBudget" DECIMAL(18,2) NOT NULL,
    "spentTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "spentDay" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "dayKey" TEXT,
    "freqCapDaily" INTEGER NOT NULL DEFAULT 3,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "sweptAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Creative" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" "CreativeKind" NOT NULL,
    "status" "CreativeStatus" NOT NULL DEFAULT 'PENDING',
    "headline" TEXT,
    "body" TEXT,
    "ctaLabel" TEXT,
    "landingUrl" TEXT NOT NULL,
    "landingCheckedAt" TIMESTAMP(3),
    "asset" BYTEA,
    "assetMime" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Creative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdDecision" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "creativeId" TEXT NOT NULL,
    "publisherId" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "viewerHash" TEXT,
    "country" TEXT,
    "localHour" INTEGER,
    "servedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "impressionAt" TIMESTAMP(3),
    "clickAt" TIMESTAMP(3),

    CONSTRAINT "AdDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdStatDay" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "publisherId" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "decisions" INTEGER NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "spend" DECIMAL(18,2) NOT NULL DEFAULT 0,

    CONSTRAINT "AdStatDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdStatHourLocal" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "localHour" INTEGER NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "spend" DECIMAL(18,2) NOT NULL DEFAULT 0,

    CONSTRAINT "AdStatHourLocal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublisherEarning" (
    "id" TEXT NOT NULL,
    "publisherId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "accrued" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublisherEarning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublisherPayout" (
    "id" TEXT NOT NULL,
    "publisherId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "hourKey" TEXT NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "amount" DECIMAL(18,2) NOT NULL,
    "memo" TEXT NOT NULL,
    "idemKey" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'QUEUED',
    "dcapiTxnId" BIGINT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "PublisherPayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdDepositCursor" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "lastTxnId" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdDepositCursor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdProcessedPosting" (
    "postingId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdProcessedPosting_pkey" PRIMARY KEY ("postingId")
);

-- CreateTable
CREATE TABLE "AdUnmatchedDeposit" (
    "id" TEXT NOT NULL,
    "postingId" BIGINT NOT NULL,
    "txnId" BIGINT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "initiatorUuid" TEXT,
    "memo" TEXT,
    "settledAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdUnmatchedDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Publisher_slug_key" ON "Publisher"("slug");

-- CreateIndex
CREATE INDEX "PublisherToken_publisherId_idx" ON "PublisherToken"("publisherId");

-- CreateIndex
CREATE INDEX "Zone_publisherId_idx" ON "Zone"("publisherId");

-- CreateIndex
CREATE UNIQUE INDEX "AdAccount_identityId_key" ON "AdAccount"("identityId");

-- CreateIndex
CREATE INDEX "AdLedgerEntry_accountId_createdAt_idx" ON "AdLedgerEntry"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "Campaign_status_idx" ON "Campaign"("status");

-- CreateIndex
CREATE INDEX "Campaign_accountId_idx" ON "Campaign"("accountId");

-- CreateIndex
CREATE INDEX "Creative_campaignId_idx" ON "Creative"("campaignId");

-- CreateIndex
CREATE INDEX "AdDecision_campaignId_servedAt_idx" ON "AdDecision"("campaignId", "servedAt");

-- CreateIndex
CREATE INDEX "AdDecision_viewerHash_campaignId_impressionAt_idx" ON "AdDecision"("viewerHash", "campaignId", "impressionAt");

-- CreateIndex
CREATE INDEX "AdDecision_campaignId_impressionAt_expiresAt_idx" ON "AdDecision"("campaignId", "impressionAt", "expiresAt");

-- CreateIndex
CREATE INDEX "AdStatDay_campaignId_day_idx" ON "AdStatDay"("campaignId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "AdStatDay_campaignId_publisherId_zone_country_day_key" ON "AdStatDay"("campaignId", "publisherId", "zone", "country", "day");

-- CreateIndex
CREATE UNIQUE INDEX "AdStatHourLocal_campaignId_day_localHour_key" ON "AdStatHourLocal"("campaignId", "day", "localHour");

-- CreateIndex
CREATE UNIQUE INDEX "PublisherEarning_publisherId_campaignId_key" ON "PublisherEarning"("publisherId", "campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "PublisherPayout_idemKey_key" ON "PublisherPayout"("idemKey");

-- CreateIndex
CREATE INDEX "PublisherPayout_publisherId_campaignId_idx" ON "PublisherPayout"("publisherId", "campaignId");

-- CreateIndex
CREATE INDEX "PublisherPayout_status_idx" ON "PublisherPayout"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AdUnmatchedDeposit_postingId_key" ON "AdUnmatchedDeposit"("postingId");

-- CreateIndex
CREATE INDEX "AdUnmatchedDeposit_status_idx" ON "AdUnmatchedDeposit"("status");

-- AddForeignKey
ALTER TABLE "PublisherToken" ADD CONSTRAINT "PublisherToken_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Zone" ADD CONSTRAINT "Zone_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdLedgerEntry" ADD CONSTRAINT "AdLedgerEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AdAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AdAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Creative" ADD CONSTRAINT "Creative_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdDecision" ADD CONSTRAINT "AdDecision_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdDecision" ADD CONSTRAINT "AdDecision_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublisherEarning" ADD CONSTRAINT "PublisherEarning_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublisherPayout" ADD CONSTRAINT "PublisherPayout_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

