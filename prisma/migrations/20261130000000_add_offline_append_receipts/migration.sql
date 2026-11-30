CREATE TABLE "OfflineAppendReceipt" (
    "id" TEXT NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "timeEntryId" INTEGER,

    CONSTRAINT "OfflineAppendReceipt_pkey" PRIMARY KEY ("id")
);
