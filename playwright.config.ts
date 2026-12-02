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
      url: "http://127.0.0.1:4000/health/live",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AI_PROVIDER: "mock",
        AUTH_DEV_EXPOSE_TOKENS: "true",
        WEB_ORIGIN: "http://127.0.0.1:5174",
        APP_PUBLIC_URL: "http://127.0.0.1:5174"
      }
    },
    {
      command: "npm run dev -w @cai/web -- --port 5174 --strictPort",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    }
  ]
});
