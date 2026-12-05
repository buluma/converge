// Shared fixtures for tests of routes behind src/lib/external-auth.ts (CON-68). Not a test file itself.
import type { ExternalScope } from "@/src/lib/external-auth";

export const TEST_REDMINE_SERVER = "https://redmine.example.com";
export const TEST_REDMINE_USER_ID = 42;

// Keys must be at least 32 characters; pad a readable prefix.
export function testApiKey(name: string): string {
  return `${name}-test-key-`.padEnd(40, "x");
}

export type TestClient = {
  name: string;
  scopes: ExternalScope[];
  redmineBaseUrl?: string;
  redmineUserId?: number;
};

// The EXTERNAL_API_CLIENTS value for these clients, each with the key testApiKey(name).
export function externalClientsEnv(clients: TestClient[]): string {
  return JSON.stringify(
    clients.map((client) => ({
      name: client.name,
      keys: [testApiKey(client.name)],
      scopes: client.scopes,
      redmineBaseUrl: client.redmineBaseUrl ?? TEST_REDMINE_SERVER,
      redmineUserId: client.redmineUserId ?? TEST_REDMINE_USER_ID,
    })),
  );
}

// The bound user a key with the default target resolves to.
export function boundUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "u1",
    emailOrUsername: "alice",
    displayName: "Alice",
    role: "USER",
    redmineBaseUrl: TEST_REDMINE_SERVER,
    redmineUserId: TEST_REDMINE_USER_ID,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}
