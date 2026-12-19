import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_E2E_BASE_URL,
  E2EPreflightError,
  validateE2EPreflight,
} from "./e2e-preflight";

describe("validateE2EPreflight", () => {
  it("allows unauthenticated runs when E2E_CLERK_USER_EMAIL is unset", () => {
    expect(validateE2EPreflight({})).toEqual({
      mode: "unauthenticated",
      baseURL: DEFAULT_E2E_BASE_URL,
    });
    expect(
      validateE2EPreflight({ PLAYWRIGHT_BASE_URL: "http://127.0.0.1:4100/" }),
    ).toEqual({
      mode: "unauthenticated",
      baseURL: "http://127.0.0.1:4100",
    });
  });

  it("rejects authenticated runs when COOKSNAP_E2E_ISOLATED is missing or not 1", () => {
    const signIn = vi.fn();
    const runAuthSetup = (env: Record<string, string | undefined>) => {
      validateE2EPreflight(env);
      signIn();
    };

    expect(() =>
      runAuthSetup({ E2E_CLERK_USER_EMAIL: "test+e2e@example.com" }),
    ).toThrow(E2EPreflightError);
    expect(() =>
      runAuthSetup({
        E2E_CLERK_USER_EMAIL: "test+e2e@example.com",
        COOKSNAP_E2E_ISOLATED: "true",
      }),
    ).toThrow(/COOKSNAP_E2E_ISOLATED=1/);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("rejects authenticated runs targeting an unapproved non-local origin", () => {
    const signIn = vi.fn();
    expect(() => {
      validateE2EPreflight({
        PLAYWRIGHT_BASE_URL: "https://cooksnap.vercel.app",
        E2E_CLERK_USER_EMAIL: "test+e2e@example.com",
        COOKSNAP_E2E_ISOLATED: "1",
      });
      signIn();
    }).toThrow(/unapproved origin/i);
    expect(signIn).not.toHaveBeenCalled();
  });

  it.each([
    ["production Convex deployment", { CONVEX_DEPLOYMENT: "prod:my-app-123" }],
    ["live Clerk publishable key", { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_abc" }],
    ["live Clerk secret key", { CLERK_SECRET_KEY: "sk_live_abc" }],
  ])("rejects authenticated runs with %s even on localhost", (_label, extra) => {
    expect(() =>
      validateE2EPreflight({
        PLAYWRIGHT_BASE_URL: "http://localhost:3000",
        E2E_CLERK_USER_EMAIL: "test+e2e@example.com",
        COOKSNAP_E2E_ISOLATED: "1",
        ...extra,
      }),
    ).toThrow(E2EPreflightError);
  });

  it.each([
    "not-a-url",
    "file:///etc/passwd",
    "http://user:pass@localhost:3000",
  ])("rejects malformed or credentialed base URL %s", (baseUrl) => {
    expect(() =>
      validateE2EPreflight({
        PLAYWRIGHT_BASE_URL: baseUrl,
        E2E_CLERK_USER_EMAIL: "test+e2e@example.com",
        COOKSNAP_E2E_ISOLATED: "1",
      }),
    ).toThrow(E2EPreflightError);
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:3001",
    "http://[::1]:3000",
    "http://cooksnap.localhost:3000",
  ])("accepts explicitly isolated local configuration (%s)", (baseUrl) => {
    expect(
      validateE2EPreflight({
        PLAYWRIGHT_BASE_URL: baseUrl,
        E2E_CLERK_USER_EMAIL: "test+e2e@example.com",
        COOKSNAP_E2E_ISOLATED: "1",
        CONVEX_DEPLOYMENT: "dev:cooksnap-dev-123",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_abc",
        CLERK_SECRET_KEY: "sk_test_abc",
      }),
    ).toEqual({
      mode: "authenticated",
      baseURL: new URL(baseUrl).origin,
    });
  });

  it("accepts an explicitly allowlisted isolated non-local origin", () => {
    expect(
      validateE2EPreflight({
        PLAYWRIGHT_BASE_URL: "https://preview-e2e.cooksnap.example",
        COOKSNAP_E2E_ALLOWED_ORIGINS: "https://preview-e2e.cooksnap.example, https://other.example",
        E2E_CLERK_USER_EMAIL: "test+e2e@example.com",
        COOKSNAP_E2E_ISOLATED: "1",
      }),
    ).toEqual({
      mode: "authenticated",
      baseURL: "https://preview-e2e.cooksnap.example",
    });
  });
});
