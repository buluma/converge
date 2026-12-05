import { NextResponse } from "next/server";
import { getAuthenticatedUserId } from "@/src/lib/auth";
import { env } from "@/src/lib/env";
import { logEvent } from "@/src/lib/log";
import { hasPermission } from "@/src/lib/rbac";
import { SlackClient } from "@/src/lib/slack";

// Which Slack channels Converge users may read through the bot (CON-63). The bot token can read every channel it
// has been added to, so a channel id from the browser must not be enough: only the channels the deployment lists
// for the Slack page (SLACK_MONITOR_CHANNEL_IDS, plus SLACK_DEFAULT_CHANNEL_ID) are readable, and only while Slack
// reports them public. Converge has no map from its users to Slack members and no user-scoped Slack tokens, so it
// cannot tell who may read a private channel; it refuses them rather than show one to everyone with slack:read.
export function readableSlackChannelIds(): string[] {
  const ids = [...env.slackMonitorChannelIds, ...(env.slackDefaultChannelId ? [env.slackDefaultChannelId] : [])];
  return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
}

// Privacy is looked up once per channel for a while rather than on every message poll.
const PRIVACY_TTL_MS = 10 * 60 * 1000;
const privacyCache = new Map<string, { isPrivate: boolean; checkedAt: number }>();

export function clearSlackChannelPrivacyCache(): void {
  privacyCache.clear();
}

async function isPrivateChannel(slack: SlackClient, channelId: string): Promise<boolean> {
  const cached = privacyCache.get(channelId);
  if (cached && Date.now() - cached.checkedAt < PRIVACY_TTL_MS) return cached.isPrivate;
  const info = await slack.getChannelInfo(channelId);
  privacyCache.set(channelId, { isPrivate: info.isPrivate, checkedAt: Date.now() });
  return info.isPrivate;
}

export type SlackReadAccess = { userId: string; channelId: string; slack: SlackClient };

// Every route that reads Slack messages goes through here. Each refusal returns before any message is fetched, and
// all but the privacy check return before Slack is called at all.
export async function requireSlackChannelRead(requestedChannelId: string | null): Promise<SlackReadAccess | NextResponse> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await hasPermission(userId, "slack:read"))) {
    return NextResponse.json({ error: "You do not have permission to read Slack" }, { status: 403 });
  }

  const channelId = requestedChannelId || env.slackDefaultChannelId;
  if (!channelId) return NextResponse.json({ error: "Channel ID not provided" }, { status: 400 });
  if (!readableSlackChannelIds().includes(channelId)) {
    logEvent("slack.channel.denied", { userId, channelId, reason: "not_listed" }, "warn");
    return NextResponse.json({ error: "This Slack channel is not available in Converge" }, { status: 403 });
  }
  if (!env.slackBotToken) return NextResponse.json({ error: "Slack bot token not configured" }, { status: 500 });

  const slack = new SlackClient(env.slackBotToken);
  let isPrivate: boolean;
  try {
    isPrivate = await isPrivateChannel(slack, channelId);
  } catch (error) {
    // Fail closed: a channel whose privacy cannot be checked is not read.
    logEvent("slack.channel.privacy_check_failed", { channelId, error: error instanceof Error ? error.message : String(error) }, "warn");
    return NextResponse.json({ error: "Could not check this Slack channel's access" }, { status: 502 });
  }
  if (isPrivate) {
    logEvent("slack.channel.denied", { userId, channelId, reason: "private" }, "warn");
    return NextResponse.json({ error: "Private Slack channels cannot be read through Converge" }, { status: 403 });
  }
  return { userId, channelId, slack };
}
