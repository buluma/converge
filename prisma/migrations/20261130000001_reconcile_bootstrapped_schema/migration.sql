-- Historical installations were provisioned from the Prisma schema and
-- recorded the legacy migration history separately. Only align the database
-- created by the new baseline, whose legacy tables are still empty.
DO $migration$
BEGIN
    IF to_regclass('"_converge_bootstrap"') IS NULL THEN
        RETURN;
    END IF;

    DROP TABLE "MbuLog", "ServerSideRulesLog", "Trace";

    ALTER TABLE "SavedView"
        ALTER COLUMN "sortOrder" SET NOT NULL,
        ALTER COLUMN "assignedToMe" SET NOT NULL,
        ALTER COLUMN "isDefault" SET NOT NULL,
        ALTER COLUMN "statusIds" SET DEFAULT ARRAY[]::INTEGER[],
        ALTER COLUMN "priorityIds" SET DEFAULT ARRAY[]::INTEGER[];

    ALTER TABLE "AiSummary"
        DROP COLUMN "createdAt",
        ALTER COLUMN "model" SET NOT NULL,
        ADD CONSTRAINT "AiSummary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        ADD CONSTRAINT "AiSummary_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

    ALTER TABLE "AiChatMessage"
        ALTER COLUMN "userId" SET NOT NULL,
        ADD CONSTRAINT "AiChatMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        ADD CONSTRAINT "AiChatMessage_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

    DROP INDEX "AiChatMessage_userId_idx", "AiChatMessage_issueId_idx";
    CREATE INDEX "AiChatMessage_userId_issueId_idx" ON "AiChatMessage"("userId", "issueId");
    CREATE INDEX "AiChatMessage_issueId_createdAt_idx" ON "AiChatMessage"("issueId", "createdAt");

    ALTER TABLE "WebhookDelivery" RENAME COLUMN "createdAt" TO "deliveredAt";
    ALTER INDEX "WebhookDelivery_createdAt_idx" RENAME TO "WebhookDelivery_deliveredAt_idx";
    ALTER TABLE "WebhookDelivery"
        ALTER COLUMN "payload" SET NOT NULL,
        ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 1,
        ADD CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id"),
        DROP CONSTRAINT "WebhookDelivery_subscriptionId_fkey",
        ADD CONSTRAINT "WebhookDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId")
            REFERENCES "WebhookSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

    ALTER TABLE "CustomReport"
        DROP COLUMN "description",
        ALTER COLUMN "config" DROP DEFAULT,
        DROP CONSTRAINT "CustomReport_userId_fkey",
        ADD CONSTRAINT "CustomReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    DROP INDEX "CustomReport_type_idx";

    ALTER TABLE "PushSubscription"
        DROP COLUMN "keys",
        ADD COLUMN "p256dh" TEXT NOT NULL,
        ADD COLUMN "auth" TEXT NOT NULL,
        ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL,
        ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

    ALTER TABLE "WakaTimeDailySummary"
        DROP CONSTRAINT "WakaTimeDailySummary_userId_fkey",
        ADD CONSTRAINT "WakaTimeDailySummary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

    ALTER TABLE "RecurringTicketSeries"
        DROP CONSTRAINT "RecurringTicketSeries_userId_fkey",
        ADD CONSTRAINT "RecurringTicketSeries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

    ALTER TABLE "RecurringTicketInstance"
        DROP CONSTRAINT "RecurringTicketInstance_seriesId_fkey",
        DROP CONSTRAINT "RecurringTicketInstance_issueId_fkey",
        ADD CONSTRAINT "RecurringTicketInstance_seriesId_fkey" FOREIGN KEY ("seriesId")
            REFERENCES "RecurringTicketSeries"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        ADD CONSTRAINT "RecurringTicketInstance_issueId_fkey" FOREIGN KEY ("issueId")
            REFERENCES "Issue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

    DROP TABLE "_converge_bootstrap";
END;
$migration$;
