-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'PRODUCER', 'ADMIN', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('MUSIC', 'IDENT', 'SWEEPER', 'LINER', 'JINGLE', 'BED', 'STINGER', 'DROP', 'PROMO', 'SPOT', 'SKIT', 'DJ_SOLO', 'SONG_INTRO', 'GENERAL_CHATTER', 'TIME_OF_DAY', 'LINK_TO_BREAK', 'LINK_TO_NEWS', 'NEWS', 'MARKET_WRAP', 'LISTENER_MAIL', 'EVERGREEN', 'FILLER', 'CALIBRATION');

-- CreateEnum
CREATE TYPE "TrackState" AS ENUM ('DRAFT', 'UPLOADING', 'UPLOADED', 'SCANNING', 'PENDING_REVIEW', 'IN_REVIEW', 'CHANGES_REQUESTED', 'REJECTED', 'APPROVED', 'READY', 'IN_ROTATION', 'RESTING', 'RIGHTS_HOLD', 'PULLED', 'RETIRED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "EndType" AS ENUM ('COLD', 'FADE', 'SEGUE');

-- CreateEnum
CREATE TYPE "RuleKind" AS ENUM ('ARTIST_SEPARATION', 'TITLE_SEPARATION', 'CATEGORY_REST', 'ENERGY_STEP', 'MOOD_SEPARATION', 'ERA_SEPARATION', 'DAYPART_RESTRICT', 'TALK_SEPARATION');

-- CreateEnum
CREATE TYPE "SourceType" AS ENUM ('CATEGORY', 'ASSET', 'POOL', 'BREAK', 'REQUEST', 'MAIL');

-- CreateEnum
CREATE TYPE "JobKind" AS ENUM ('RENDER', 'RERENDER', 'MAIL_RENDER', 'SPOT_RENDER');

-- CreateEnum
CREATE TYPE "JobState" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'QUARANTINED');

-- CreateEnum
CREATE TYPE "MailStatus" AS ENUM ('NEW', 'SCREENING', 'APPROVED', 'SCHEDULED', 'AIRED', 'REJECTED', 'DELETED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "emailVerified" TIMESTAMP(3),
    "image" TEXT,
    "discordId" TEXT,
    "mcUuid" TEXT,
    "mcName" TEXT,
    "role" "Role" NOT NULL DEFAULT 'USER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "Station" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "epoch" INTEGER NOT NULL DEFAULT 1,
    "evergreenEpochMs" BIGINT NOT NULL DEFAULT 0,
    "logHorizonHours" INTEGER NOT NULL DEFAULT 6,
    "talkoverChance" DOUBLE PRECISION NOT NULL DEFAULT 0.3,
    "talkStalenessDays" INTEGER NOT NULL DEFAULT 30,
    "artistSepMinutes" INTEGER NOT NULL DEFAULT 60,
    "titleSepMinutes" INTEGER NOT NULL DEFAULT 240,
    "lufsTarget" DOUBLE PRECISION NOT NULL DEFAULT -16,
    "truePeakDbtp" DOUBLE PRECISION NOT NULL DEFAULT -1.5,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Station_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Artist" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "mcUuid" TEXT,
    "creditName" TEXT NOT NULL,
    "bio" TEXT,
    "links" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Artist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Track" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "artistId" TEXT,
    "kind" "AssetKind" NOT NULL,
    "state" "TrackState" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "onAirCreditName" TEXT NOT NULL DEFAULT '',
    "notes" TEXT,
    "masterKey" TEXT,
    "airOpusKey" TEXT,
    "airAacKey" TEXT,
    "peaksKey" TEXT,
    "transcodeVersion" INTEGER NOT NULL DEFAULT 1,
    "sourceContainer" TEXT,
    "sourceCodec" TEXT,
    "sha256" TEXT,
    "bytes" INTEGER,
    "durationMs" INTEGER,
    "cueInMs" INTEGER NOT NULL DEFAULT 0,
    "cueOutMs" INTEGER,
    "introMs" INTEGER NOT NULL DEFAULT 0,
    "outroMs" INTEGER,
    "segueStartMs" INTEGER,
    "endType" "EndType" NOT NULL DEFAULT 'FADE',
    "coldIntro" BOOLEAN NOT NULL DEFAULT false,
    "markersVerifiedAt" TIMESTAMP(3),
    "lufsIntegrated" DOUBLE PRECISION,
    "truePeakDb" DOUBLE PRECISION,
    "lra" DOUBLE PRECISION,
    "playoutGainDb" DOUBLE PRECISION,
    "playoutGainClamped" BOOLEAN NOT NULL DEFAULT false,
    "loudnormLinearHeld" BOOLEAN NOT NULL DEFAULT true,
    "clipped" BOOLEAN NOT NULL DEFAULT false,
    "qcNote" TEXT,
    "renderToolVersion" TEXT,
    "category" TEXT,
    "poolTag" TEXT,
    "energy" INTEGER,
    "mood" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "era" TEXT,
    "separationArtistKey" TEXT NOT NULL DEFAULT '',
    "separationTitleKey" TEXT NOT NULL DEFAULT '',
    "daypartStart" INTEGER,
    "daypartEnd" INTEGER,
    "pairedTrackId" TEXT,
    "requestable" BOOLEAN NOT NULL DEFAULT false,
    "restUntil" TIMESTAMP(3),
    "weight" INTEGER NOT NULL DEFAULT 100,
    "namedPlayerUuids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isSatirical" BOOLEAN NOT NULL DEFAULT false,
    "playCount" INTEGER NOT NULL DEFAULT 0,
    "lastAiredAt" TIMESTAMP(3),
    "lastScheduledAt" TIMESTAMP(3),
    "pulledAt" TIMESTAMP(3),
    "pulledBy" TEXT,
    "pulledReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Track_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Submission" (
    "id" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "uploadKey" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "warranted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Submission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "targetTurnoverHours" INTEGER,
    "historyDepth" INTEGER NOT NULL DEFAULT 8,
    "daypartStart" INTEGER,
    "daypartEnd" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Rule" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "kind" "RuleKind" NOT NULL,
    "value" INTEGER NOT NULL,
    "scopeCategory" TEXT,
    "breakable" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Clock" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Clock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClockPosition" (
    "id" TEXT NOT NULL,
    "clockId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "sourceType" "SourceType" NOT NULL,
    "kind" "AssetKind",
    "category" TEXT,
    "poolTag" TEXT,
    "trackId" TEXT,
    "allowTalkover" BOOLEAN NOT NULL DEFAULT false,
    "avails" INTEGER,
    "unitSeconds" INTEGER,
    "hardTimeMinute" INTEGER,

    CONSTRAINT "ClockPosition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GridSlot" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "dow" INTEGER NOT NULL,
    "hour" INTEGER NOT NULL,
    "clockId" TEXT NOT NULL,

    CONSTRAINT "GridSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LogItem" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "hourKey" TEXT NOT NULL,
    "seq" BIGINT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "kind" "AssetKind" NOT NULL,
    "trackId" TEXT,
    "talkoverTrackId" TEXT,
    "talkoverStartMs" INTEGER,
    "duckToPct" INTEGER,
    "clockPositionId" TEXT,
    "spotUnitSeconds" INTEGER,
    "spotOrdinalInPod" INTEGER,
    "unscheduledReason" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "publishedVersion" INTEGER,
    "droppedAt" TIMESTAMP(3),
    "droppedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LogItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Spin" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "seq" BIGINT NOT NULL,
    "trackId" TEXT,
    "kind" "AssetKind" NOT NULL,
    "airedAt" TIMESTAMP(3) NOT NULL,
    "durationPlayedMs" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'ROTATION',
    "listeners" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Spin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListenerSample" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "web" INTEGER NOT NULL DEFAULT 0,
    "relay" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ListenerSample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudioJob" (
    "id" TEXT NOT NULL,
    "kind" "JobKind" NOT NULL DEFAULT 'RENDER',
    "state" "JobState" NOT NULL DEFAULT 'QUEUED',
    "trackId" TEXT,
    "mailId" TEXT,
    "sourceKey" TEXT,
    "spec" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "error" TEXT,
    "deterministic" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AudioJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mail" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "uploadKey" TEXT NOT NULL,
    "durationMs" INTEGER,
    "topic" TEXT NOT NULL,
    "inCharacter" BOOLEAN NOT NULL DEFAULT true,
    "consentId" TEXT NOT NULL,
    "status" "MailStatus" NOT NULL DEFAULT 'NEW',
    "reviewerId" TEXT,
    "reviewNote" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "trackId" TEXT,
    "retainUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Consent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "consentVersion" INTEGER NOT NULL,
    "consentText" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "scope" TEXT,

    CONSTRAINT "Consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Request" (
    "id" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "note" TEXT,
    "decidedBy" TEXT,
    "playedSeq" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Claim" (
    "id" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "complainantUserId" TEXT,
    "complainantName" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "assertion" TEXT NOT NULL,
    "heldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "counterNoticeBy" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "decision" TEXT,
    "decidedBy" TEXT,

    CONSTRAINT "Claim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "JobRun" (
    "id" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "ok" BOOLEAN,
    "detail" TEXT,
    "ms" INTEGER,

    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT,
    "action" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_discordId_key" ON "User"("discordId");

-- CreateIndex
CREATE UNIQUE INDEX "User_mcUuid_key" ON "User"("mcUuid");

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX "Station_slug_key" ON "Station"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Artist_userId_key" ON "Artist"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Artist_mcUuid_key" ON "Artist"("mcUuid");

-- CreateIndex
CREATE INDEX "Artist_status_idx" ON "Artist"("status");

-- CreateIndex
CREATE INDEX "Track_stationId_state_kind_idx" ON "Track"("stationId", "state", "kind");

-- CreateIndex
CREATE INDEX "Track_stationId_category_lastScheduledAt_idx" ON "Track"("stationId", "category", "lastScheduledAt");

-- CreateIndex
CREATE INDEX "Track_stationId_category_lastAiredAt_idx" ON "Track"("stationId", "category", "lastAiredAt");

-- CreateIndex
CREATE INDEX "Track_stationId_poolTag_lastScheduledAt_idx" ON "Track"("stationId", "poolTag", "lastScheduledAt");

-- CreateIndex
CREATE INDEX "Track_pairedTrackId_idx" ON "Track"("pairedTrackId");

-- CreateIndex
CREATE INDEX "Submission_trackId_idx" ON "Submission"("trackId");

-- CreateIndex
CREATE UNIQUE INDEX "Category_stationId_code_key" ON "Category"("stationId", "code");

-- CreateIndex
CREATE INDEX "Rule_stationId_enabled_idx" ON "Rule"("stationId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Clock_stationId_name_key" ON "Clock"("stationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ClockPosition_clockId_ordinal_key" ON "ClockPosition"("clockId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "GridSlot_stationId_dow_hour_key" ON "GridSlot"("stationId", "dow", "hour");

-- CreateIndex
CREATE INDEX "LogItem_stationId_startAt_idx" ON "LogItem"("stationId", "startAt");

-- CreateIndex
CREATE INDEX "LogItem_stationId_hourKey_ordinal_idx" ON "LogItem"("stationId", "hourKey", "ordinal");

-- CreateIndex
CREATE INDEX "LogItem_stationId_version_publishedVersion_idx" ON "LogItem"("stationId", "version", "publishedVersion");

-- CreateIndex
CREATE UNIQUE INDEX "LogItem_stationId_seq_key" ON "LogItem"("stationId", "seq");

-- CreateIndex
CREATE INDEX "Spin_stationId_airedAt_idx" ON "Spin"("stationId", "airedAt");

-- CreateIndex
CREATE INDEX "Spin_trackId_airedAt_idx" ON "Spin"("trackId", "airedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Spin_stationId_seq_key" ON "Spin"("stationId", "seq");

-- CreateIndex
CREATE INDEX "ListenerSample_stationId_at_idx" ON "ListenerSample"("stationId", "at");

-- CreateIndex
CREATE INDEX "AudioJob_state_nextAttemptAt_idx" ON "AudioJob"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "AudioJob_trackId_idx" ON "AudioJob"("trackId");

-- CreateIndex
CREATE INDEX "Mail_stationId_status_idx" ON "Mail"("stationId", "status");

-- CreateIndex
CREATE INDEX "Mail_retainUntil_idx" ON "Mail"("retainUntil");

-- CreateIndex
CREATE INDEX "Consent_userId_kind_idx" ON "Consent"("userId", "kind");

-- CreateIndex
CREATE INDEX "Request_stationId_status_idx" ON "Request"("stationId", "status");

-- CreateIndex
CREATE INDEX "Claim_trackId_idx" ON "Claim"("trackId");

-- CreateIndex
CREATE INDEX "Claim_decidedAt_idx" ON "Claim"("decidedAt");

-- CreateIndex
CREATE INDEX "JobRun_job_startedAt_idx" ON "JobRun"("job", "startedAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_createdAt_idx" ON "AuditLog"("actorId", "createdAt");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artist" ADD CONSTRAINT "Artist_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rule" ADD CONSTRAINT "Rule_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Clock" ADD CONSTRAINT "Clock_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClockPosition" ADD CONSTRAINT "ClockPosition_clockId_fkey" FOREIGN KEY ("clockId") REFERENCES "Clock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GridSlot" ADD CONSTRAINT "GridSlot_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GridSlot" ADD CONSTRAINT "GridSlot_clockId_fkey" FOREIGN KEY ("clockId") REFERENCES "Clock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LogItem" ADD CONSTRAINT "LogItem_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LogItem" ADD CONSTRAINT "LogItem_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LogItem" ADD CONSTRAINT "LogItem_talkoverTrackId_fkey" FOREIGN KEY ("talkoverTrackId") REFERENCES "Track"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Spin" ADD CONSTRAINT "Spin_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Spin" ADD CONSTRAINT "Spin_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListenerSample" ADD CONSTRAINT "ListenerSample_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudioJob" ADD CONSTRAINT "AudioJob_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mail" ADD CONSTRAINT "Mail_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mail" ADD CONSTRAINT "Mail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mail" ADD CONSTRAINT "Mail_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "Consent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consent" ADD CONSTRAINT "Consent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Request" ADD CONSTRAINT "Request_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Request" ADD CONSTRAINT "Request_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Request" ADD CONSTRAINT "Request_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;
