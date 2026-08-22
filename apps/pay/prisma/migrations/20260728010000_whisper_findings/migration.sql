-- Standing questions and their current answers.
--
-- The job writes state, weight, evidence and clears. It never writes an ack column:
-- that is what makes an acknowledgement survive a re-run. Reopening requires the
-- evidence hash to have changed AND the change to clear a per-kind threshold, so an
-- acknowledgement pins evidence rather than time.

CREATE TABLE "WhisperFinding" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "weight" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "evidence" JSONB NOT NULL,
    "evidenceHash" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMP(3),
    "ackAt" TIMESTAMP(3),
    "ackBy" TEXT,
    "ackNote" TEXT,
    "ackEvidenceHash" TEXT,
    "snoozeUntil" TIMESTAMP(3),
    "questionId" TEXT NOT NULL,
    "cycles" INTEGER NOT NULL DEFAULT 0,
    "deliveredAt" TIMESTAMP(3),
    "deliveredHash" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhisperFinding_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhisperFinding_key_key" ON "WhisperFinding"("key");
CREATE INDEX "WhisperFinding_state_severity_idx" ON "WhisperFinding"("state", "severity");
CREATE INDEX "WhisperFinding_kind_idx" ON "WhisperFinding"("kind");
CREATE INDEX "WhisperFinding_subjectType_subjectKey_idx" ON "WhisperFinding"("subjectType", "subjectKey");
