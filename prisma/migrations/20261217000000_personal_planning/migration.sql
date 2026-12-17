-- CreateTable
CREATE TABLE "PersonalPlan" (
    "issueId" TEXT NOT NULL,
    "parentId" TEXT,
    "tags" TEXT NOT NULL DEFAULT '',
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "triaged" BOOLEAN NOT NULL DEFAULT false,
    "email" BOOLEAN NOT NULL DEFAULT false,
    "snooze" TEXT,
    "reminder" TEXT,
    "repeat" TEXT,
    "nextId" TEXT,
    "mergedInto" TEXT,

    CONSTRAINT "PersonalPlan_pkey" PRIMARY KEY ("issueId")
);

-- CreateTable
CREATE TABLE "PersonalFile" (
    "id" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "content" BYTEA NOT NULL,

    CONSTRAINT "PersonalFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PersonalFile_issueId_idx" ON "PersonalFile"("issueId");

-- AddForeignKey
ALTER TABLE "PersonalPlan" ADD CONSTRAINT "PersonalPlan_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonalFile" ADD CONSTRAINT "PersonalFile_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
