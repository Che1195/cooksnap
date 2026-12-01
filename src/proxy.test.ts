import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import "./proxy";

type ProxyHandler = (auth: { protect: () => Promise<void> }, request: NextRequest) => Promise<void>;

const { clerkMiddleware } = vi.hoisted(() => ({
  clerkMiddleware: vi.fn<(handler: ProxyHandler) => void>(),
}));

vi.mock("@clerk/nextjs/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clerk/nextjs/server")>()),
  clerkMiddleware,
}));

test.each([
  ["/login", true],
  ["/login/factor-one", true],
  ["/signup", true],
  ["/signup/verify-email-address", true],
  ["/api", true],
  ["/api/scrape", true],
  ["/manifest.webmanifest", true],
  ["/sw.js", true],
  ["/loginfoo", false],
  ["/signupfoo", false],
  ["/apifoo", false],
  ["/recipes", false],
])("matches %s as public: %s", async (pathname, isPublic) => {
  const protect = vi.fn(async () => {});
  const [[handler]] = clerkMiddleware.mock.calls;

  await handler({ protect }, new NextRequest(new URL(pathname, "https://cooksnap.test")));

  expect(protect).toHaveBeenCalledTimes(isPublic ? 0 : 1);
});
