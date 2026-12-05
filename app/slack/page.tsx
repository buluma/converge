import { requireCurrentUser } from "@/src/lib/auth";
import { env } from "@/src/lib/env";
import { hasPermission } from "@/src/lib/rbac";
import { readableSlackChannelIds } from "@/src/lib/slack-channel-policy";
import { SlackClient, type SlackMessage } from "@/src/lib/slack";
import { SlackMessagesClient } from "./slack-client";
import { SlackErrorView } from "./error-view";

export const runtime = "nodejs";

export default async function SlackPage() {
  // Validate session
  const user = await requireCurrentUser();

  let error: string | null = null;
  let messages: SlackMessage[] = [];
  let initialUserNames: Record<string, string> = {};
  let channels: Array<{ id: string; name: string }> = [];
  const defaultChannelId = env.slackDefaultChannelId || "";
  let initialChannelId = defaultChannelId;

  try {
    if (!(await hasPermission(user.id, "slack:read"))) {
      throw new Error("You do not have permission to read Slack.");
    }
    if (!env.slackBotToken) {
      throw new Error("Slack bot token not configured.");
    }

    const slack = new SlackClient(env.slackBotToken);
    
    // CON-63: only the channels the API will serve (src/lib/slack-channel-policy.ts): the listed ones that are public.
    // Unconfigured deployments used to fall back to every channel the bot could see.
    const readable = readableSlackChannelIds();
    if (readable.length === 0) {
      throw new Error("No Slack channels configured: set SLACK_MONITOR_CHANNEL_IDS or SLACK_DEFAULT_CHANNEL_ID.");
    }
    const infos = await Promise.all(readable.map((id) => slack.getChannelInfo(id).catch(() => null)));
    channels = infos
      .filter((info): info is NonNullable<typeof info> => info !== null && !info.isPrivate)
      .map(({ id, name }) => ({ id, name }));
    if (channels.length === 0) {
      throw new Error("None of the configured Slack channels is a public channel the bot can read.");
    }

    const targetChannelId = channels.some((c) => c.id === defaultChannelId) ? defaultChannelId : channels[0].id;
    initialChannelId = targetChannelId;

    if (targetChannelId) {
      messages = await slack.getChannelMessages(targetChannelId);
      
      // Pre-fetch user names for initial display
      const userIds = Array.from(new Set(messages.map(m => m.user).filter(Boolean) as string[]));
      const userMap = await slack.getUsers(userIds);
      initialUserNames = Object.fromEntries(userMap);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : "Failed to load Slack data";
    console.error("Slack page error:", err);
  }

  return (
    <main className="dashboard">
      {error ? (
        <SlackErrorView error={error} />
      ) : (
        <SlackMessagesClient 
          initialMessages={messages} 
          initialUserNames={initialUserNames}
          channelId={initialChannelId}
          channels={channels}
          refreshIntervalMs={env.slackRefreshIntervalMs}
          channelCount={channels.length}
        />
      )}
    </main>
  );
}
