import { defineConfig, devices } from "@playwright/test";
import { validateE2EPreflight } from "./src/lib/e2e-preflight";

const preflight = validateE2EPreflight(process.env);

/**
 * E2E smoke tests. Requirements:
 *  - An already-running CookSnap instance (at http://localhost:3000 by default
 *    or PLAYWRIGHT_BASE_URL pointing to an approved local / allowlisted origin).
 *    Playwright never auto-starts a dev server.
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
});
