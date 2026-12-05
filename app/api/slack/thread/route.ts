import { NextRequest, NextResponse } from "next/server";
import { requireSlackChannelRead } from "@/src/lib/slack-channel-policy";
import { trackFailure } from "@/src/lib/telemetry";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const requestedChannelId = searchParams.get("channelId");
  const threadTs = searchParams.get("threadTs");

  if (!requestedChannelId) {
    return NextResponse.json(
      { error: "Channel ID not provided" },
      { status: 400 }
    );
  }

  // CON-63: slack:read and the deployment's channel list, checked before any reply is fetched.
  const access = await requireSlackChannelRead(requestedChannelId);
  if (access instanceof NextResponse) return access;
  const { channelId, slack: slackClient } = access;

  if (!threadTs) {
    return NextResponse.json(
      { error: "Thread timestamp not provided" },
      { status: 400 }
    );
  }

  try {
    const messages = await slackClient.getThreadReplies(channelId, threadTs);

    // Collect all user IDs for name lookup
    const userIds = new Set<string>();
    messages.forEach((msg) => {
      if (msg.user) userIds.add(msg.user);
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
    trackFailure({ event: "slack.thread.fetch.failed", error, metricName: "slack_thread_fetch_failed" });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch thread" },
      { status: 500 }
    );
  }
}
