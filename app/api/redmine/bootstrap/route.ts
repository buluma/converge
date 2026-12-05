import { prisma } from "@/src/lib/db";
import { env } from "@/src/lib/env";
import { jsonError } from "@/src/lib/http";
import { logEvent } from "@/src/lib/log";
import { connectRedmineAccount } from "@/src/lib/redmine-connect";
import { setSessionCookie } from "@/src/lib/session";
import { SETUP_TOKEN_HEADER, setupTokenAccepted, setupTokenRequired } from "@/src/lib/setup-token";
import { runSyncJob } from "@/src/lib/sync";

function configuredFromEnv(): boolean {
  return Boolean(env.redmineBaseUrl && env.redmineApiKey);
}

function requiresSetupToken(): boolean {
  return setupTokenRequired(env.setupToken, process.env.NODE_ENV === "production");
}

export async function GET() {
  const configured = configuredFromEnv();
  try {
    const activeCredentials = await prisma.userRedmineCredential.count({ where: { isActive: true } });
    const canBootstrap = configured && activeCredentials === 0;

    return Response.json({
      configured,
      canBootstrap,
      activeCredentials,
      requiresSetupToken: requiresSetupToken(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to check bootstrap state";
    return Response.json(
      {
        configured,
        canBootstrap: false,
        activeCredentials: 0,
        requiresSetupToken: requiresSetupToken(),
        degraded: true,
        error: message,
      },
      { status: 503 },
    );
  }
}

export async function POST(request: Request) {
  try {
    logEvent("redmine.bootstrap.requested");
    // Checked before anything else, so an unauthorized caller learns nothing and changes nothing.
    if (requiresSetupToken() && !setupTokenAccepted(env.setupToken, request.headers.get(SETUP_TOKEN_HEADER))) {
      logEvent("redmine.bootstrap.unauthorized", undefined, "warn");
      return jsonError(
        env.setupToken ? "A valid setup token is required" : "First-run setup is disabled. Set SETUP_TOKEN to enable it.",
        403,
      );
    }
    if (!configuredFromEnv()) {
      logEvent("redmine.bootstrap.missing_env", undefined, "warn");
      return jsonError("Missing REDMINE_BASE_URL or REDMINE_API_KEY in environment", 400);
    }

    const activeCredentials = await prisma.userRedmineCredential.count({ where: { isActive: true } });
    if (activeCredentials > 0) {
      logEvent("redmine.bootstrap.blocked_existing_credentials", { activeCredentials }, "warn");
      return jsonError("Bootstrap is only available on first run", 409);
    }

    const user = await connectRedmineAccount(env.redmineBaseUrl!, env.redmineApiKey!);
    await setSessionCookie(user.id);
    const job = await runSyncJob(user.id, "full_manual");
    logEvent("redmine.bootstrap.succeeded", { userId: user.id, syncJobId: job.jobId });

    return Response.json({
      ok: true,
      user: {
        id: user.id,
        username: user.emailOrUsername,
        displayName: user.displayName,
      },
      syncJobId: job.jobId,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to bootstrap from environment";
    logEvent("redmine.bootstrap.failed", { error: message }, "error");
    return jsonError(message, 400);
  }
}
