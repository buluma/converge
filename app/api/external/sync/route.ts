import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/src/lib/db";
import { runSyncJob } from "@/src/lib/sync";
import { requireExternalRedmine, requireExternalUser } from "@/src/lib/external-auth";
import { trackFailure, trackInfo } from "@/src/lib/telemetry";

export const runtime = "nodejs";

// POST /api/external/sync  — trigger a full sync for the system user
// GET  /api/external/sync  — return latest sync job status
// Requires an EXTERNAL_API_CLIENTS key with sync:read (GET) or sync:run (POST) in the X-API-Key header.

function formatJob(job: { id: string; jobType: string; status: string; startedAt: Date | null; endedAt: Date | null; error: string | null; createdAt: Date }) {
  const durationMs = job.startedAt && job.endedAt
    ? job.endedAt.getTime() - job.startedAt.getTime()
    : null;
  return {
    id: job.id,
    job_type: job.jobType,
    status: job.status,
    started_at: job.startedAt?.toISOString() ?? null,
    ended_at: job.endedAt?.toISOString() ?? null,
    duration_ms: durationMs,
    error: job.error ?? null,
    created_at: job.createdAt.toISOString(),
  };
}

export async function GET(request: NextRequest) {
  const auth = await requireExternalUser(request, "sync:read");
  if (auth instanceof NextResponse) return auth;

  try {
    const user = auth.user;

    const [latestJob, state] = await Promise.all([
      prisma.syncJob.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      }),
      prisma.syncState.findUnique({ where: { userId: user.id } }),
    ]);

    return NextResponse.json({
      latest_job: latestJob ? formatJob(latestJob) : null,
      state: state ? {
        last_incremental_sync_at: state.lastIncrementalSyncAt?.toISOString() ?? null,
        last_full_sync_at: state.lastFullSyncAt?.toISOString() ?? null,
        last_sync_status: state.lastSyncStatus,
        last_error: state.lastError ?? null,
        running_job_id: state.runningJobId ?? null,
      } : null,
    });
  } catch (error) {
    trackFailure({ event: "external.sync.status.failed", error, metricName: "external_sync_status_failed" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireExternalRedmine(request, "sync:run");
  if (auth instanceof NextResponse) return auth;

  try {
    const user = auth.user;

    trackInfo("external.sync.triggered", { userId: user.id });
    const { jobId } = await runSyncJob(user.id, "full_manual");
    const job = await prisma.syncJob.findUnique({ where: { id: jobId } });

    return NextResponse.json({
      ok: true,
      job_id: jobId,
      job: job ? formatJob(job) : null,
    });
  } catch (error) {
    trackFailure({ event: "external.sync.trigger.failed", error, metricName: "external_sync_trigger_failed" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
