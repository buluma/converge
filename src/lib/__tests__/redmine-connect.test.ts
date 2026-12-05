import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeUser = {
  id: string;
  emailOrUsername: string;
  displayName: string;
  role: "USER" | "ADMIN";
  redmineBaseUrl: string | null;
  redmineUserId: number | null;
};
type FakeCredential = { userId: string; baseUrl: string; apiKeyEncrypted: string; apiKeyIv: string; isActive: boolean };

const { db, redmineUsers } = vi.hoisted(() => ({
  db: { users: [] as FakeUser[], credentials: [] as FakeCredential[], nextId: 1 },
  // `${baseUrl}|${apiKey}` -> the Redmine user that key belongs to on that server.
  redmineUsers: new Map<string, { id: number; login: string; firstname: string; lastname: string }>(),
}));

vi.mock("@/src/lib/db", () => {
  const withCredential = (user: FakeUser) => ({ ...user, credential: db.credentials.find((c) => c.userId === user.id) ?? null });
  return {
    prisma: {
      user: {
        findUnique: vi.fn(async ({ where }) => {
          const key = where.redmineBaseUrl_redmineUserId;
          return db.users.find((u) => u.redmineBaseUrl === key.redmineBaseUrl && u.redmineUserId === key.redmineUserId) ?? null;
        }),
        findMany: vi.fn(async ({ where }) =>
          db.users.filter((u) => (where.redmineUserId === null ? u.redmineUserId === null : true)).map(withCredential),
        ),
        create: vi.fn(async ({ data }) => {
          const user: FakeUser = { id: `user-${db.nextId++}`, role: "USER", redmineBaseUrl: null, redmineUserId: null, ...data };
          db.users.push(user);
          return user;
        }),
        update: vi.fn(async ({ where, data }) => {
          const user = db.users.find((u) => u.id === where.id)!;
          Object.assign(user, data);
          return user;
        }),
      },
      userRedmineCredential: {
        upsert: vi.fn(async ({ where, create, update }) => {
          const existing = db.credentials.find((c) => c.userId === where.userId);
          if (existing) Object.assign(existing, update);
          else db.credentials.push({ ...create });
        }),
      },
      syncState: { upsert: vi.fn() },
    },
  };
});

vi.mock("@/src/lib/crypto", () => ({
  encryptText: (text: string) => ({ encrypted: text, iv: "iv" }),
  decryptText: (encrypted: string) => encrypted,
}));

vi.mock("@/src/lib/log", () => ({ logEvent: vi.fn() }));

vi.mock("@/src/lib/redmine-destination", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/lib/redmine-destination")>()),
  assertRedmineBaseUrlAllowed: vi.fn(),
}));

vi.mock("@/src/lib/redmine", () => ({
  RedmineClient: class {
    constructor(
      private baseUrl: string,
      private apiKey: string,
    ) {}
    async getCurrentUser() {
      const user = redmineUsers.get(`${this.baseUrl.replace(/\/+$/, "")}|${this.apiKey}`);
      if (!user) throw new Error("Redmine request failed (401)");
      return user;
    }
  },
}));

import { connectRedmineAccount } from "@/src/lib/redmine-connect";

const A = "https://redmine-a.example.com";
const B = "https://redmine-b.example.com";

function redmineUser(server: string, apiKey: string, id: number, login: string) {
  redmineUsers.set(`${server}|${apiKey}`, { id, login, firstname: login, lastname: "" });
}

describe("connectRedmineAccount identity binding (CON-59)", () => {
  beforeEach(() => {
    db.users = [];
    db.credentials = [];
    db.nextId = 1;
    redmineUsers.clear();
  });

  it("binds a new user to the server and remote id", async () => {
    redmineUser(A, "key-a", 7, "alice");

    const user = await connectRedmineAccount(`${A}/`, "key-a");

    expect(user).toMatchObject({ emailOrUsername: "alice", redmineBaseUrl: A, redmineUserId: 7 });
    expect(db.credentials).toEqual([expect.objectContaining({ userId: user.id, baseUrl: A })]);
  });

  it("keeps identical logins on two servers as separate users with separate roles", async () => {
    redmineUser(A, "key-a", 7, "alice");
    redmineUser(B, "key-b", 7, "alice");
    const onA = await connectRedmineAccount(A, "key-a");
    onA.role = "ADMIN";

    const onB = await connectRedmineAccount(B, "key-b");

    expect(onB.id).not.toBe(onA.id);
    expect(onB.role).toBe("USER");
    expect(db.users).toHaveLength(2);
    expect(db.credentials.find((c) => c.userId === onA.id)?.baseUrl).toBe(A);
  });

  it("returns the same user on a later sign-in, following a renamed login", async () => {
    redmineUser(A, "key-a", 7, "alice");
    const first = await connectRedmineAccount(A, "key-a");
    redmineUser(A, "key-a2", 7, "alice.smith");

    const again = await connectRedmineAccount(A, "key-a2");

    expect(again.id).toBe(first.id);
    expect(again.emailOrUsername).toBe("alice.smith");
    expect(db.users).toHaveLength(1);
  });

  it("does not hand a bound user to someone who now holds their old login", async () => {
    redmineUser(A, "key-a", 7, "alice");
    const original = await connectRedmineAccount(A, "key-a");
    redmineUser(A, "key-mallory", 9, "alice");

    const other = await connectRedmineAccount(A, "key-mallory");

    expect(other.id).not.toBe(original.id);
    expect(other.redmineUserId).toBe(9);
  });

  it("claims an unbound user when its stored key proves the same remote id, keeping its role", async () => {
    db.users.push({ id: "legacy", emailOrUsername: "alice", displayName: "Alice", role: "ADMIN", redmineBaseUrl: null, redmineUserId: null });
    db.credentials.push({ userId: "legacy", baseUrl: `${A}/`, apiKeyEncrypted: "stored-key", apiKeyIv: "iv", isActive: true });
    redmineUser(A, "stored-key", 7, "alice");
    redmineUser(A, "fresh-key", 7, "alice");

    const user = await connectRedmineAccount(A, "fresh-key");

    expect(user.id).toBe("legacy");
    expect(user).toMatchObject({ role: "ADMIN", redmineBaseUrl: A, redmineUserId: 7 });
    expect(db.users).toHaveLength(1);
  });

  it("does not claim an unbound user on a matching login when its stored key belongs to someone else", async () => {
    db.users.push({ id: "legacy", emailOrUsername: "alice", displayName: "Alice", role: "ADMIN", redmineBaseUrl: null, redmineUserId: null });
    db.credentials.push({ userId: "legacy", baseUrl: A, apiKeyEncrypted: "stored-key", apiKeyIv: "iv", isActive: true });
    redmineUser(A, "stored-key", 7, "alice");
    redmineUser(A, "attacker-key", 9, "alice");

    const user = await connectRedmineAccount(A, "attacker-key");

    expect(user.id).not.toBe("legacy");
    expect(user.role).toBe("USER");
    expect(db.users.find((u) => u.id === "legacy")).toMatchObject({ role: "ADMIN", redmineUserId: null });
  });

  it("does not claim an unbound user whose credential is for another server, even with the same remote id", async () => {
    db.users.push({ id: "legacy", emailOrUsername: "alice", displayName: "Alice", role: "ADMIN", redmineBaseUrl: null, redmineUserId: null });
    db.credentials.push({ userId: "legacy", baseUrl: B, apiKeyEncrypted: "stored-key", apiKeyIv: "iv", isActive: true });
    redmineUser(B, "stored-key", 7, "alice");
    redmineUser(A, "key-a", 7, "alice");

    const user = await connectRedmineAccount(A, "key-a");

    expect(user.id).not.toBe("legacy");
  });

  it("skips an unbound user whose stored key no longer works", async () => {
    db.users.push({ id: "legacy", emailOrUsername: "alice", displayName: "Alice", role: "ADMIN", redmineBaseUrl: null, redmineUserId: null });
    db.credentials.push({ userId: "legacy", baseUrl: A, apiKeyEncrypted: "revoked-key", apiKeyIv: "iv", isActive: true });
    redmineUser(A, "key-a", 7, "alice");

    const user = await connectRedmineAccount(A, "key-a");

    expect(user.id).not.toBe("legacy");
    expect(user.redmineUserId).toBe(7);
  });
});
