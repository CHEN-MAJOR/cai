import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:5174",
    channel: process.env.PLAYWRIGHT_CHANNEL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  webServer: [
    {
      command: "npm run dev -w @cai/api",
      url: "http://127.0.0.1:4100/health/live",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        PORT: "4100",
        AI_PROVIDER: "mock",
        AUTH_DEV_EXPOSE_TOKENS: "true",
        GITHUB_CLIENT_ID: "test-client",
        GITHUB_CLIENT_SECRET: "test-secret",
        GOOGLE_CLIENT_ID: "test-google-client",
        GOOGLE_CLIENT_SECRET: "test-google-secret",
        WEB_ORIGIN: "http://127.0.0.1:5174",
        APP_PUBLIC_URL: "http://127.0.0.1:5174"
      }
    },
    {
      command:
        "npx cross-env VITE_API_BASE_URL=http://127.0.0.1:4100 npm run dev -w @cai/web -- --port 5174 --strictPort",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: false,
      timeout: 120_000
    }
  ]
});
