import { defineConfig, devices } from '@playwright/test';

// Single source of truth for the external-API clients used by
// e2e/external-api.spec.ts. This file loads in the runner's main process
// before workers fork, so setting the env here reaches both the spec
// (process inheritance) and the webServer (env block below).
//
// Keys are scoped and act for one bound user (CON-68): the spec seeds a user
// with this Redmine server and user id, and each key below acts for it. The
// identity is fictional; e2e never calls Redmine through these keys.
process.env.E2E_EXTERNAL_API_KEY ||= 'e2e-external-api-key-'.padEnd(40, 'x');
process.env.E2E_EXTERNAL_READ_KEY ||= 'e2e-external-read-key-'.padEnd(40, 'x');
process.env.E2E_REDMINE_BASE_URL ||= 'https://redmine.e2e.invalid';
process.env.E2E_REDMINE_USER_ID ||= '990001';

const externalApiClients = JSON.stringify(
  [
    { name: 'e2e', key: process.env.E2E_EXTERNAL_API_KEY, scopes: ['tickets:read', 'tickets:update', 'correlation:read', 'correlation:run'] },
    { name: 'e2e-reader', key: process.env.E2E_EXTERNAL_READ_KEY, scopes: ['tickets:read'] },
  ].map(({ key, ...client }) => ({
    ...client,
    keys: [key],
    redmineBaseUrl: process.env.E2E_REDMINE_BASE_URL,
    redmineUserId: Number(process.env.E2E_REDMINE_USER_ID),
  })),
);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    env: {
      ...(process.env as Record<string, string>),
      EXTERNAL_API_CLIENTS: externalApiClients,
    },
  },
});
