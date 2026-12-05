import type { User } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { decryptText, encryptText } from "@/src/lib/crypto";
import { logEvent } from "@/src/lib/log";
import { RedmineClient } from "@/src/lib/redmine";
import { assertRedmineBaseUrlAllowed, canonicalRedmineBaseUrl } from "@/src/lib/redmine-destination";

function displayName(firstname: string, lastname: string, fallback: string): string {
  const name = `${firstname} ${lastname}`.trim();
  return name || fallback;
}

export async function connectRedmineAccount(baseUrl: string, apiKey: string) {
  const normalizedBaseUrl = baseUrl.replace(/\/$/, "");
  assertRedmineBaseUrlAllowed(normalizedBaseUrl);
  const server = canonicalRedmineBaseUrl(normalizedBaseUrl);
  if (!server) {
    throw new Error("Redmine base URL must be a plain http(s) URL");
  }
  const client = new RedmineClient(normalizedBaseUrl, apiKey);
  const currentUser = await client.getCurrentUser();
  const user = await findOrCreateUser(server, {
    id: currentUser.id,
    login: currentUser.login,
    displayName: displayName(currentUser.firstname, currentUser.lastname, currentUser.login),
  });

  const encrypted = encryptText(apiKey);

  await prisma.userRedmineCredential.upsert({
    where: { userId: user.id },
    update: {
      baseUrl: normalizedBaseUrl,
      apiKeyEncrypted: encrypted.encrypted,
      apiKeyIv: encrypted.iv,
      isActive: true,
      lastValidatedAt: new Date(),
    },
    create: {
      userId: user.id,
      baseUrl: normalizedBaseUrl,
      apiKeyEncrypted: encrypted.encrypted,
      apiKeyIv: encrypted.iv,
      isActive: true,
      lastValidatedAt: new Date(),
    },
  });

  await prisma.syncState.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id },
  });

  return user;
}

type RemoteUser = { id: number; login: string; displayName: string };

// CON-59: a user is the pair (Redmine server, user id there). A login is only a name: two approved servers can each
// have an "alice", and a login can be renamed and reissued on one server, so neither may pick the account, its role or
// its records.
async function findOrCreateUser(server: string, remote: RemoteUser): Promise<User> {
  const profile = { emailOrUsername: remote.login, displayName: remote.displayName };
  const identity = { redmineBaseUrl: server, redmineUserId: remote.id };

  const bound = await prisma.user.findUnique({ where: { redmineBaseUrl_redmineUserId: identity } });
  if (bound) {
    return prisma.user.update({ where: { id: bound.id }, data: profile });
  }

  const claimed = await claimUnboundUser(server, remote.id);
  if (claimed) {
    logEvent("redmine.identity.bound", { userId: claimed.id, redmineBaseUrl: server, redmineUserId: remote.id });
    return prisma.user.update({ where: { id: claimed.id }, data: { ...profile, ...identity } });
  }

  try {
    return await prisma.user.create({ data: { ...profile, ...identity } });
  } catch (error) {
    // Two sign-ins for the same new user can race; the loser takes the row the winner created.
    if ((error as { code?: string }).code !== "P2002") throw error;
    const winner = await prisma.user.findUnique({ where: { redmineBaseUrl_redmineUserId: identity } });
    if (!winner) throw error;
    return prisma.user.update({ where: { id: winner.id }, data: profile });
  }
}

// Users from before CON-59 have no identity yet. One is claimed only when the API key stored with it, sent to the
// server stored with it, answers as the same Redmine user: proof that it already belonged to them. A user whose key no
// longer works stays unbound, and its owner gets a new account on their next sign-in.
async function claimUnboundUser(server: string, remoteUserId: number): Promise<User | null> {
  const unbound = await prisma.user.findMany({ where: { redmineUserId: null }, include: { credential: true } });
  for (const candidate of unbound) {
    const cred = candidate.credential;
    if (!cred || canonicalRedmineBaseUrl(cred.baseUrl) !== server) continue;
    try {
      const owner = await new RedmineClient(cred.baseUrl, decryptText(cred.apiKeyEncrypted, cred.apiKeyIv)).getCurrentUser();
      if (owner.id === remoteUserId) {
        const { credential: _credential, ...user } = candidate;
        return user;
      }
    } catch (error) {
      logEvent(
        "redmine.identity.claim_check_failed",
        { userId: candidate.id, error: error instanceof Error ? error.message : String(error) },
        "warn",
      );
    }
  }
  return null;
}
