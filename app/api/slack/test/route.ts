import { NextResponse } from "next/server";
import { getAuthenticatedUserId } from "@/src/lib/auth";
import { env } from "@/src/lib/env";
import { hasPermission } from "@/src/lib/rbac";
import { SlackNotifier } from "@/src/lib/slack-notifier";
import { trackFailure } from "@/src/lib/telemetry";

export async function POST() {
  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // CON-63: a test post lands in the team's channel, so it is a Slack management action, not something any user can do.
  if (!(await hasPermission(userId, "slack:manage"))) {
    return NextResponse.json({ error: "You do not have permission to manage Slack notifications" }, { status: 403 });
  }

  if (!env.slackBotToken) {
    return NextResponse.json(
      { error: "Slack bot token not configured" },
      { status: 500 }
    );
  }

  const channelId = env.slackNotifyChannelId || env.slackDefaultChannelId;
  if (!channelId) {
    return NextResponse.json(
      { error: "No Slack channel configured" },
      { status: 400 }
    );
  }

  try {
    const config = SlackNotifier.createDefaultConfig(channelId, env.redmineBaseUrl || "");
    const notifier = new SlackNotifier(env.slackBotToken, config);
    await notifier.testNotification();
    return NextResponse.json({ success: true, message: "Test notification sent" });
  } catch (error) {
    trackFailure({ event: "slack.test_notification.failed", error, metricName: "slack_test_notification_failed" });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}
