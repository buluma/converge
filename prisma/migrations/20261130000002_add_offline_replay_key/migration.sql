-- Records the Idempotency-Key of each queued offline comment or time entry,
-- so a replay of a write Redmine already accepted returns the first result
-- instead of writing it again. Redmine itself ignores Idempotency-Key.
CREATE TABLE "OfflineReplayKey" (
    "userId" TEXT NOT NULL,
    "redmineBaseUrl" TEXT NOT NULL,
    "redmineIssueId" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "resultJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfflineReplayKey_pkey" PRIMARY KEY ("userId", "redmineBaseUrl", "redmineIssueId", "action", "idempotencyKey"),
    CONSTRAINT "OfflineReplayKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
