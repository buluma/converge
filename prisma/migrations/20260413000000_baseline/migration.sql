-- The historical migrations expect these objects to predate Prisma Migrate.
-- A successful first migration identifies installations that already have them.
DO $migration$
BEGIN
    -- Shadow database replay can run without a migration history table.
    IF to_regclass('"_prisma_migrations"') IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM "_prisma_migrations"
            WHERE migration_name = '20260414000000_add_local_issue_support'
              AND finished_at IS NOT NULL AND rolled_back_at IS NULL
        ) THEN
            RETURN;
        END IF;
    END IF;

    CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'EDITOR', 'USER', 'VIEWER');

    CREATE TABLE "User" (
        "id" TEXT NOT NULL,
        "emailOrUsername" TEXT NOT NULL,
        "displayName" TEXT NOT NULL,
        "role" "UserRole" NOT NULL DEFAULT 'USER',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "User_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "Favorite" (
        "id" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "issueId" INTEGER NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Favorite_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "RedmineUser" (
        "id" INTEGER NOT NULL,
        "name" TEXT NOT NULL,
        "login" TEXT,
        "email" TEXT,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "RedmineUser_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "RedmineEnumeration" (
        "id" INTEGER NOT NULL,
        "kind" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "isDefault" BOOLEAN NOT NULL DEFAULT false,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "position" INTEGER,
        "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "RedmineEnumeration_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "UserRedmineCredential" (
        "userId" TEXT NOT NULL,
        "baseUrl" TEXT NOT NULL,
        "apiKeyEncrypted" TEXT NOT NULL,
        "apiKeyIv" TEXT NOT NULL,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "lastValidatedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "UserRedmineCredential_pkey" PRIMARY KEY ("userId")
    );

    CREATE TABLE "Issue" (
        "id" TEXT NOT NULL,
        "redmineIssueId" INTEGER NOT NULL,
        "redmineBaseUrl" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "subject" TEXT NOT NULL,
        "description" TEXT,
        "projectName" TEXT,
        "tracker" TEXT,
        "priority" TEXT,
        "priorityId" INTEGER,
        "statusId" INTEGER NOT NULL,
        "statusName" TEXT NOT NULL,
        "parentIssueId" INTEGER,
        "parentIssueLabel" TEXT,
        "assignedToId" INTEGER,
        "assignedToName" TEXT,
        "authorId" INTEGER,
        "authorName" TEXT,
        "categoryId" INTEGER,
        "categoryName" TEXT,
        "startDate" TIMESTAMP(3),
        "estimatedHours" DOUBLE PRECISION,
        "spentHours" DOUBLE PRECISION DEFAULT 0,
        "customFieldsJson" JSONB,
        "updatedOnRemote" TIMESTAMP(3) NOT NULL,
        "dueDate" TIMESTAMP(3),
        "doneRatio" INTEGER,
        "allowedStatusesJson" JSONB,
        "childrenJson" JSONB,
        "lastActivityAt" TIMESTAMP(3),
        "lastActivityType" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "Issue_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "IssueAttachment" (
        "id" TEXT NOT NULL,
        "redmineAttachmentId" INTEGER NOT NULL,
        "issueId" TEXT NOT NULL,
        "filename" TEXT NOT NULL,
        "filesize" INTEGER NOT NULL,
        "contentType" TEXT,
        "author" TEXT,
        "createdOnRemote" TIMESTAMP(3),
        "downloadUrl" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "IssueAttachment_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "IssueRelation" (
        "id" TEXT NOT NULL,
        "redmineRelationId" INTEGER NOT NULL,
        "issueId" TEXT NOT NULL,
        "targetIssueId" INTEGER NOT NULL,
        "relationType" TEXT NOT NULL,
        "delay" INTEGER,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "IssueRelation_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "IssueActivityEvent" (
        "id" TEXT NOT NULL,
        "issueId" TEXT NOT NULL,
        "eventType" TEXT NOT NULL,
        "source" TEXT NOT NULL,
        "sourceRemoteId" TEXT,
        "eventAt" TIMESTAMP(3) NOT NULL,
        "summary" TEXT,
        "dedupeKey" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "IssueActivityEvent_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "InternalNote" (
        "id" TEXT NOT NULL,
        "issueId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "content" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "InternalNote_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "IssueGithubLink" (
        "id" TEXT NOT NULL,
        "issueId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "repositoryFullName" TEXT NOT NULL,
        "githubIssueNumber" INTEGER,
        "githubPrNumber" INTEGER,
        "url" TEXT NOT NULL,
        "title" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "IssueGithubLink_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "IssueJournal" (
        "id" TEXT NOT NULL,
        "redmineJournalId" INTEGER NOT NULL,
        "issueId" TEXT NOT NULL,
        "author" TEXT,
        "notes" TEXT,
        "createdOnRemote" TIMESTAMP(3) NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "IssueJournal_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "TimeEntry" (
        "id" TEXT NOT NULL,
        "redmineTimeEntryId" INTEGER,
        "issueId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "hours" DOUBLE PRECISION NOT NULL,
        "activityId" INTEGER NOT NULL,
        "activityName" TEXT,
        "authorName" TEXT,
        "comments" TEXT,
        "spentOn" TIMESTAMP(3) NOT NULL,
        "source" TEXT,
        "wakaTimeDate" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TimeEntry_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "SyncState" (
        "userId" TEXT NOT NULL,
        "lastIncrementalSyncAt" TIMESTAMP(3),
        "lastFullSyncAt" TIMESTAMP(3),
        "lastSyncStatus" TEXT NOT NULL DEFAULT 'idle',
        "lastError" TEXT,
        "runningJobId" TEXT,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "SyncState_pkey" PRIMARY KEY ("userId")
    );

    CREATE TABLE "SyncJob" (
        "id" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "jobType" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "startedAt" TIMESTAMP(3),
        "endedAt" TIMESTAMP(3),
        "error" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "SyncJob_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "StatusCatalog" (
        "id" INTEGER NOT NULL,
        "name" TEXT NOT NULL,
        "isClosed" BOOLEAN NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "StatusCatalog_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "EnumerationCatalog" (
        "key" TEXT NOT NULL,
        "remoteId" INTEGER NOT NULL,
        "kind" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "isDefault" BOOLEAN NOT NULL DEFAULT false,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "position" INTEGER,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "EnumerationCatalog_pkey" PRIMARY KEY ("key")
    );

    CREATE TABLE "LeaderLock" (
        "name" TEXT NOT NULL,
        "ownerId" TEXT NOT NULL,
        "heartbeatAt" TIMESTAMP(3) NOT NULL,
        "expiresAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "LeaderLock_pkey" PRIMARY KEY ("name")
    );

    CREATE TABLE "IssueEmbedding" (
        "id" TEXT NOT NULL,
        "issueId" TEXT NOT NULL,
        "embedding" TEXT NOT NULL,
        "model" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "IssueEmbedding_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "WebLog" (
        "id" TEXT NOT NULL,
        "userId" TEXT,
        "message" TEXT NOT NULL,
        "level" TEXT NOT NULL,
        "source" TEXT,
        "url" TEXT,
        "stack" TEXT,
        "userAgent" TEXT,
        "meta" JSONB,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "WebLog_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "mbu_logs" (
        "id" BIGINT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "backtrace" TEXT NOT NULL,
        "log_level" VARCHAR(20) NOT NULL,
        "trace_type" VARCHAR(20) NOT NULL,
        "trace_id" VARCHAR(50) NOT NULL,
        "code" VARCHAR(100) NOT NULL,
        "host" VARCHAR(255) NOT NULL,
        "createdBy" INTEGER,
        "updatedBy" INTEGER,
        "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "environment" VARCHAR(20) NOT NULL DEFAULT 'staging',
        CONSTRAINT "mbu_logs_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "server_side_rules_log" (
        "id" BIGINT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "action_name" VARCHAR(100) NOT NULL,
        "status" VARCHAR(50) NOT NULL,
        "script_name" VARCHAR(200) NOT NULL,
        "duration" DECIMAL(10,3) NOT NULL,
        "ram_usage" INTEGER NOT NULL,
        "cpu_usage" INTEGER NOT NULL,
        "host" VARCHAR(255) NOT NULL,
        "is_error" BOOLEAN NOT NULL DEFAULT false,
        "error_descr" TEXT,
        "process_id" INTEGER,
        "request_id" VARCHAR(100),
        "thread_id" BIGINT,
        "db_requests_time" DECIMAL(10,3),
        "co_model" VARCHAR(50),
        "co_record_id" INTEGER,
        "res_type" VARCHAR(200),
        "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "environment" VARCHAR(20) NOT NULL DEFAULT 'staging',
        CONSTRAINT "server_side_rules_log_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "traces" (
        "id" BIGINT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "trace_id" BIGINT NOT NULL,
        "trace_type" VARCHAR(20) NOT NULL,
        "log_level" VARCHAR(20) NOT NULL,
        "backtrace" TEXT NOT NULL,
        "code" VARCHAR(100),
        "context" TEXT,
        "host" VARCHAR(255) NOT NULL,
        "resource_id" INTEGER,
        "resource_type" VARCHAR(200),
        "resource_path" VARCHAR(500),
        "createdBy" INTEGER,
        "updatedBy" INTEGER,
        "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "environment" VARCHAR(20) NOT NULL DEFAULT 'staging',
        CONSTRAINT "traces_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "AuditLog" (
        "id" TEXT NOT NULL,
        "userId" TEXT,
        "userEmail" TEXT,
        "action" TEXT NOT NULL,
        "entityType" TEXT NOT NULL,
        "entityId" TEXT,
        "changes" JSONB,
        "ipAddress" TEXT,
        "userAgent" TEXT,
        "metadata" JSONB,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "ApiRateLimit" (
        "id" TEXT NOT NULL,
        "key" TEXT NOT NULL,
        "keyType" TEXT NOT NULL,
        "endpoint" TEXT NOT NULL,
        "count" INTEGER NOT NULL DEFAULT 1,
        "windowStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "ApiRateLimit_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "WebhookSubscription" (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "url" TEXT NOT NULL,
        "secret" TEXT NOT NULL DEFAULT '',
        "events" TEXT NOT NULL DEFAULT '[]',
        "active" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "createdBy" TEXT NOT NULL,
        "lastTriggeredAt" TIMESTAMP(3),
        "lastStatus" INTEGER,
        "failureCount" INTEGER NOT NULL DEFAULT 0,
        CONSTRAINT "WebhookSubscription_pkey" PRIMARY KEY ("id")
    );

    -- These empty AI tables receive the early ALTERs. They are removed immediately
    -- before the historical migration that creates the full AI tables.
    CREATE TABLE "AiSummary" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "AiChatMessage" ("id" TEXT PRIMARY KEY);

    CREATE TABLE "MobileApiToken" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        CONSTRAINT "MobileApiToken_userId_fkey" FOREIGN KEY ("userId")
            REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    -- Tracks this bootstrap until the legacy DDL is aligned with schema.prisma.
    CREATE TABLE "_converge_bootstrap" ();

    CREATE UNIQUE INDEX "User_emailOrUsername_key" ON "User"("emailOrUsername");
    CREATE UNIQUE INDEX "Favorite_userId_issueId_key" ON "Favorite"("userId", "issueId");
    CREATE INDEX "RedmineUser_name_idx" ON "RedmineUser"("name");
    CREATE INDEX "RedmineUser_isActive_idx" ON "RedmineUser"("isActive");
    CREATE INDEX "RedmineEnumeration_kind_isActive_idx" ON "RedmineEnumeration"("kind", "isActive");
    CREATE INDEX "RedmineEnumeration_kind_position_idx" ON "RedmineEnumeration"("kind", "position");
    CREATE UNIQUE INDEX "Issue_userId_redmineBaseUrl_redmineIssueId_key" ON "Issue"("userId", "redmineBaseUrl", "redmineIssueId");
    CREATE INDEX "Issue_userId_statusId_idx" ON "Issue"("userId", "statusId");
    CREATE INDEX "Issue_userId_updatedOnRemote_idx" ON "Issue"("userId", "updatedOnRemote");
    CREATE INDEX "Issue_userId_lastActivityAt_idx" ON "Issue"("userId", "lastActivityAt");
    CREATE INDEX "Issue_parentIssueId_idx" ON "Issue"("parentIssueId");
    CREATE UNIQUE INDEX "IssueAttachment_issueId_redmineAttachmentId_key" ON "IssueAttachment"("issueId", "redmineAttachmentId");
    CREATE INDEX "IssueAttachment_issueId_createdOnRemote_idx" ON "IssueAttachment"("issueId", "createdOnRemote");
    CREATE UNIQUE INDEX "IssueRelation_issueId_redmineRelationId_key" ON "IssueRelation"("issueId", "redmineRelationId");
    CREATE INDEX "IssueRelation_issueId_relationType_idx" ON "IssueRelation"("issueId", "relationType");
    CREATE UNIQUE INDEX "IssueActivityEvent_dedupeKey_key" ON "IssueActivityEvent"("dedupeKey");
    CREATE INDEX "IssueActivityEvent_issueId_eventAt_idx" ON "IssueActivityEvent"("issueId", "eventAt");
    CREATE INDEX "IssueActivityEvent_issueId_eventType_idx" ON "IssueActivityEvent"("issueId", "eventType");
    CREATE INDEX "InternalNote_issueId_idx" ON "InternalNote"("issueId");
    CREATE INDEX "InternalNote_userId_idx" ON "InternalNote"("userId");
    CREATE INDEX "InternalNote_issueId_createdAt_idx" ON "InternalNote"("issueId", "createdAt" DESC);
    CREATE UNIQUE INDEX "IssueGithubLink_issueId_url_key" ON "IssueGithubLink"("issueId", "url");
    CREATE INDEX "IssueGithubLink_issueId_createdAt_idx" ON "IssueGithubLink"("issueId", "createdAt");
    CREATE INDEX "IssueGithubLink_userId_createdAt_idx" ON "IssueGithubLink"("userId", "createdAt");
    CREATE UNIQUE INDEX "IssueJournal_issueId_redmineJournalId_key" ON "IssueJournal"("issueId", "redmineJournalId");
    CREATE INDEX "IssueJournal_issueId_createdOnRemote_idx" ON "IssueJournal"("issueId", "createdOnRemote");
    CREATE UNIQUE INDEX "TimeEntry_issueId_redmineTimeEntryId_key" ON "TimeEntry"("issueId", "redmineTimeEntryId");
    CREATE UNIQUE INDEX "TimeEntry_issueId_wakaTimeDate_key" ON "TimeEntry"("issueId", "wakaTimeDate");
    CREATE INDEX "TimeEntry_userId_spentOn_idx" ON "TimeEntry"("userId", "spentOn");
    CREATE INDEX "TimeEntry_issueId_idx" ON "TimeEntry"("issueId");
    CREATE INDEX "SyncJob_userId_createdAt_idx" ON "SyncJob"("userId", "createdAt");
    CREATE INDEX "EnumerationCatalog_kind_remoteId_idx" ON "EnumerationCatalog"("kind", "remoteId");
    CREATE INDEX "EnumerationCatalog_kind_isActive_idx" ON "EnumerationCatalog"("kind", "isActive");
    CREATE UNIQUE INDEX "IssueEmbedding_issueId_key" ON "IssueEmbedding"("issueId");
    CREATE INDEX "IssueEmbedding_issueId_idx" ON "IssueEmbedding"("issueId");
    CREATE INDEX "WebLog_createdAt_idx" ON "WebLog"("createdAt" DESC);
    CREATE INDEX "WebLog_level_idx" ON "WebLog"("level");
    CREATE INDEX "WebLog_userId_idx" ON "WebLog"("userId");
    CREATE INDEX "WebLog_source_idx" ON "WebLog"("source");
    CREATE UNIQUE INDEX "mbu_logs_id_environment_host_key" ON "mbu_logs"("id", "environment", "host");
    CREATE INDEX "mbu_logs_host_idx" ON "mbu_logs"("host");
    CREATE INDEX "mbu_logs_createdAt_idx" ON "mbu_logs"("createdAt" DESC);
    CREATE INDEX "mbu_logs_log_level_idx" ON "mbu_logs"("log_level");
    CREATE INDEX "mbu_logs_trace_type_idx" ON "mbu_logs"("trace_type");
    CREATE INDEX "mbu_logs_log_level_createdAt_idx" ON "mbu_logs"("log_level", "createdAt" DESC);
    CREATE UNIQUE INDEX "server_side_rules_log_id_environment_host_key" ON "server_side_rules_log"("id", "environment", "host");
    CREATE INDEX "server_side_rules_log_host_idx" ON "server_side_rules_log"("host");
    CREATE INDEX "server_side_rules_log_createdAt_idx" ON "server_side_rules_log"("createdAt" DESC);
    CREATE INDEX "server_side_rules_log_status_idx" ON "server_side_rules_log"("status");
    CREATE INDEX "server_side_rules_log_is_error_idx" ON "server_side_rules_log"("is_error");
    CREATE INDEX "server_side_rules_log_script_name_idx" ON "server_side_rules_log"("script_name");
    CREATE INDEX "server_side_rules_log_status_createdAt_idx" ON "server_side_rules_log"("status", "createdAt" DESC);
    CREATE UNIQUE INDEX "traces_id_environment_host_key" ON "traces"("id", "environment", "host");
    CREATE INDEX "traces_host_idx" ON "traces"("host");
    CREATE INDEX "traces_createdAt_idx" ON "traces"("createdAt" DESC);
    CREATE INDEX "traces_log_level_idx" ON "traces"("log_level");
    CREATE INDEX "traces_trace_type_idx" ON "traces"("trace_type");
    CREATE INDEX "traces_resource_type_idx" ON "traces"("resource_type");
    CREATE INDEX "traces_log_level_createdAt_idx" ON "traces"("log_level", "createdAt" DESC);
    CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");
    CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");
    CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");
    CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt" DESC);
    CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt" DESC);
    CREATE UNIQUE INDEX "ApiRateLimit_key_keyType_endpoint_key" ON "ApiRateLimit"("key", "keyType", "endpoint");
    CREATE INDEX "ApiRateLimit_key_windowStart_idx" ON "ApiRateLimit"("key", "windowStart");
    CREATE INDEX "WebhookSubscription_active_idx" ON "WebhookSubscription"("active");

    ALTER TABLE "Favorite" ADD CONSTRAINT "Favorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "UserRedmineCredential" ADD CONSTRAINT "UserRedmineCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "Issue" ADD CONSTRAINT "Issue_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "IssueAttachment" ADD CONSTRAINT "IssueAttachment_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "IssueRelation" ADD CONSTRAINT "IssueRelation_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "IssueActivityEvent" ADD CONSTRAINT "IssueActivityEvent_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "InternalNote" ADD CONSTRAINT "InternalNote_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "InternalNote" ADD CONSTRAINT "InternalNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "IssueGithubLink" ADD CONSTRAINT "IssueGithubLink_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "IssueGithubLink" ADD CONSTRAINT "IssueGithubLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "IssueJournal" ADD CONSTRAINT "IssueJournal_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "SyncState" ADD CONSTRAINT "SyncState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "SyncJob" ADD CONSTRAINT "SyncJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END;
$migration$;
