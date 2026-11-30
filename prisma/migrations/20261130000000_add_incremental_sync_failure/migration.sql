CREATE TABLE "IncrementalSyncFailure" (
    "userId" TEXT NOT NULL,
    "redmineBaseUrl" TEXT NOT NULL,
    "redmineIssueId" INTEGER NOT NULL,

    CONSTRAINT "IncrementalSyncFailure_pkey" PRIMARY KEY ("userId", "redmineBaseUrl", "redmineIssueId"),
    CONSTRAINT "IncrementalSyncFailure_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
