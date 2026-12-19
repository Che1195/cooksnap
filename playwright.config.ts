import { defineConfig, devices } from "@playwright/test";
import { validateE2EPreflight } from "./src/lib/e2e-preflight";

const preflight = validateE2EPreflight(process.env);

/**
 * E2E smoke tests. Requirements:
 *  - A CookSnap instance: either a dev server on :3000 (auto-started via
 *    webServer below) or PLAYWRIGHT_BASE_URL pointing to an approved local
 *    (or COOKSNAP_E2E_ALLOWED_ORIGINS) test origin.
 *  - A disposable Clerk dev-instance user named by E2E_CLERK_USER_EMAIL and
 *    COOKSNAP_E2E_ISOLATED=1 confirming an isolated test backend.
 *    The core-loop spec writes real data (recipes, meal plans, shopping
 *    items) — never point it at a personal or production account.
 */
export default defineConfig({
  testDir: "./e2e",
  // Playwright clears this directory before a run. Keep other evaluation
  // artifacts under test-results outside this disposable subdirectory.
  outputDir: "test-results/playwright",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: preflight.baseURL,
    trace: "retain-on-failure",
    // Playwright's bundled Chromium lags Chrome's security fixes and runs
    // unsandboxed by default. Sandbox it on macOS (local runs); Linux CI
    // runners and containers often can't start the sandbox.
    launchOptions: { chromiumSandbox: process.platform === "darwin" },
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/ },
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        storageState: "playwright/.clerk/user.json",
      },
      dependencies: ["setup"],
    },
  ],
  ...(process.env.PLAYWRIGHT_BASE_URL
    ? {}
    : {
        webServer: {
          command: "bun run dev",
          url: "http://localhost:3000",
          reuseExistingServer: true,
          timeout: 120_000,
        },
      }),
});
