import { clerk, clerkSetup } from "@clerk/testing/playwright";
import { test as setup } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateE2EPreflight } from "../src/lib/e2e-preflight";

setup.describe.configure({ mode: "serial" });

const authFile = path.join(__dirname, "../playwright/.clerk/user.json");
const preflight = validateE2EPreflight(process.env);

setup("clerk testing token", async () => {
  if (preflight.mode === "authenticated") {
    validateE2EPreflight(process.env);
    await clerkSetup();
  }
});

if (preflight.mode === "authenticated") {
  setup("sign in test user", async ({ page }) => {
    validateE2EPreflight(process.env);
    await page.goto("/login");
    await clerk.signIn({ page, emailAddress: process.env.E2E_CLERK_USER_EMAIL! });
    await page.goto("/");
    await page.getByLabel("Recipe URL").waitFor();
    await page.context().storageState({ path: authFile });
  });
} else {
  setup("write empty storage state", async () => {
    await mkdir(path.dirname(authFile), { recursive: true });
    await writeFile(authFile, JSON.stringify({ cookies: [], origins: [] }));
  });
}
