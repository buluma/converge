import { NextRequest, NextResponse } from "next/server";
import { requireSlackChannelRead } from "@/src/lib/slack-channel-policy";
import { trackFailure } from "@/src/lib/telemetry";

export async function GET(request: NextRequest) {
  // CON-63: slack:read and the deployment's channel list, checked before any message is fetched.
  const access = await requireSlackChannelRead(request.nextUrl.searchParams.get("channelId"));
  if (access instanceof NextResponse) return access;
  const { channelId, slack: slackClient } = access;

  try {
    const messages = await slackClient.getChannelMessages(channelId, { limit: 100 });

    // Collect all user IDs for name lookup
    const userIds = new Set<string>();
    messages.forEach((msg) => {
      if (msg.user) userIds.add(msg.user);
      if (msg.replyUsers) {
        msg.replyUsers.forEach((u) => userIds.add(u));
      }
    });

    // Batch fetch user names
    const users: Record<string, string> = {};
    if (userIds.size > 0) {
      const userMap = await slackClient.getUsers(Array.from(userIds));
      userMap.forEach((name, id) => {
        users[id] = name;
      });
    }

    return NextResponse.json({ messages, users });
  } catch (error) {
    trackFailure({ event: "slack.messages.list.failed", error, metricName: "slack_messages_list_failed" });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch Slack messages" },
      { status: 500 }
    );
  }
}
