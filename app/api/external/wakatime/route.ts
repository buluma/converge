import { NextRequest, NextResponse } from "next/server";
import { syncWakaTimeSummaries, queryWakaTimeHistory } from "@/src/lib/wakatime-sync";
import { requireExternalUser } from "@/src/lib/external-auth";
import { isRateLimited } from "@/src/lib/rate-limit";
import { trackFailure } from "@/src/lib/telemetry";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireExternalUser(request, "wakatime:read");
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = request.nextUrl;
  const start = searchParams.get("start") ?? undefined;
  const end = searchParams.get("end") ?? undefined;
  const project = searchParams.get("project") ?? undefined;

  try {
    const user = auth.user;

    const data = await queryWakaTimeHistory(user.id, { start, end, project });
    return NextResponse.json({ data, count: data.length });
  } catch (error) {
    trackFailure({ event: "external.wakatime.query.failed", error, metricName: "external_wakatime_query_failed" });
    return NextResponse.json({ error: "Failed to query history" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireExternalUser(request, "wakatime:sync");
  if (auth instanceof NextResponse) return auth;

  const apiKey = process.env.WAKATIME_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "WakaTime not configured" }, { status: 503 });
  }

  // Same cap as the internal route (app/api/wakatime/history/route.ts) — at
  // BATCH_DAYS=28 (wakatime-sync.ts), a range much larger than this means
  // dozens of sequential WakaTime API calls in one synchronous request,
  // risking a proxy/hosting timeout with no partial-progress feedback.
  const rl = isRateLimited({ key: "external-wakatime-sync", max: 5, windowMs: 60_000 });
  if (rl.limited) {
    return NextResponse.json({ error: "Rate limited" }, { status: 429 });
  }

  try {
    const user = auth.user;

    const body = await request.json().catch(() => ({}));
    const days = typeof body.days === "number" ? Math.min(body.days, 365) : 14;
    const result = await syncWakaTimeSummaries(user.id, apiKey, { days, force: body.force === true });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    trackFailure({ event: "external.wakatime.sync.failed", error, metricName: "external_wakatime_sync_failed" });
    const message = error instanceof Error ? error.message : "Sync failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
