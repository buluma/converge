ALTER TABLE "AiChatMessage"
  ADD COLUMN "threadId" TEXT,
  ADD COLUMN "chatDetails" JSONB,
  ADD COLUMN "actionState" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3);

CREATE INDEX "AiChatMessage_userId_threadId_createdAt_idx" ON "AiChatMessage"("userId", "threadId", "createdAt");
