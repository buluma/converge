import { prisma } from "@/src/lib/db";
import { requireCurrentUser } from "@/src/lib/auth";
import { jsonError } from "@/src/lib/http";
import { isRedmineErrorMessage } from "@/src/lib/redmine";

export async function GET() {
  try {
    const user = await requireCurrentUser();
    const [state, latestJob, latestFinishedJob, credential] = await Promise.all([
      prisma.syncState.findUnique({ where: { userId: user.id } }),
      prisma.syncJob.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }),
      prisma.syncJob.findFirst({
        where: { userId: user.id, status: { in: ["success", "failed"] } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.userRedmineCredential.findUnique({ where: { userId: user.id }, select: { updatedAt: true } }),
    ]);

    // Redmine answers 401 when the stored API key is revoked or wrong. Use the
    // latest finished job so the flag holds while the next sync runs, and only
    // count a failure newer than the stored key: reconnecting replaces the key
    // and clears it before the next sync.
    const redmineKeyRejected =
      latestFinishedJob?.status === "failed" &&
      isRedmineErrorMessage(latestFinishedJob.error, 401) &&
      (!credential || latestFinishedJob.createdAt > credential.updatedAt);

    return Response.json({
      state,
      latestJob,
      redmineKeyRejected,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to fetch sync status";
    const status = message === "Unauthorized" ? 401 : 400;
    return jsonError(message, status);
  }
}
