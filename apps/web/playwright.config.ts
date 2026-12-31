import { defineConfig } from "@playwright/test";

// The Vite server the checks run against. E2E_PORT moves it when 4177 is taken
// on a developer's machine; CI uses the default.
const port = Number(process.env.E2E_PORT ?? 4177);

export default defineConfig({
  testDir: "./e2e",
  testMatch: /\.spec\.ts$/,
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // One line per test, so a failure in CI reads `<route> — <check>` in the job log
  // (Playwright's CI default is dots). The HTML report is what CI uploads on failure.
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "on-first-retry",
  },
  // Chromium only (epic #178 design, the checks task): the checks measure layout, not browser quirks.
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/e2e.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
