/**
 * Programmatic target and isolation preflight for authenticated Playwright E2E
 * tests. Fails closed before browser startup, sign-in, navigation, or writes
 * unless the target origin and disposable/isolated environment are explicitly
 * approved.
 */

export const DEFAULT_E2E_BASE_URL = "http://localhost:3000";

export class E2EPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "E2EPreflightError";
  }
}

export interface E2EPreflightResult {
  mode: "unauthenticated" | "authenticated";
  baseURL: string;
}

function parseHttpOrigin(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new E2EPreflightError(`Invalid ${label}: "${raw}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new E2EPreflightError(
      `${label} must use http or https (received "${parsed.protocol}")`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new E2EPreflightError(`${label} must not contain embedded credentials`);
  }
  return parsed;
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1" ||
    normalized.endsWith(".localhost")
  );
}

function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const allowed = new Set<string>();
  if (!raw) return allowed;
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    allowed.add(parseHttpOrigin(trimmed, "COOKSNAP_E2E_ALLOWED_ORIGINS entry").origin);
  }
  return allowed;
}

export function validateE2EPreflight(
  env: Record<string, string | undefined> = process.env,
): E2EPreflightResult {
  const rawBaseUrl = env.PLAYWRIGHT_BASE_URL?.trim() || DEFAULT_E2E_BASE_URL;
  const parsed = parseHttpOrigin(rawBaseUrl, "PLAYWRIGHT_BASE_URL");
  const email = env.E2E_CLERK_USER_EMAIL?.trim();

  if (!email) {
    return { mode: "unauthenticated", baseURL: parsed.origin };
  }

  if (env.COOKSNAP_E2E_ISOLATED?.trim() !== "1") {
    throw new E2EPreflightError(
      "Refusing to run authenticated E2E tests without COOKSNAP_E2E_ISOLATED=1 confirming a disposable test account and isolated dev backend.",
    );
  }

  const allowedOrigins = parseAllowedOrigins(env.COOKSNAP_E2E_ALLOWED_ORIGINS);
  if (!isLocalHostname(parsed.hostname) && !allowedOrigins.has(parsed.origin)) {
    throw new E2EPreflightError(
      `Refusing to run authenticated E2E tests against unapproved origin "${parsed.origin}". Use a local origin (localhost / 127.0.0.1) or explicitly allowlist an isolated test origin in COOKSNAP_E2E_ALLOWED_ORIGINS.`,
    );
  }

  if (env.CONVEX_DEPLOYMENT?.trim().toLowerCase().startsWith("prod:")) {
    throw new E2EPreflightError(
      "Refusing to run authenticated E2E tests against a production Convex deployment.",
    );
  }

  if (env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim().startsWith("pk_live_")) {
    throw new E2EPreflightError(
      "Refusing to run authenticated E2E tests with a live Clerk publishable key.",
    );
  }

  if (env.CLERK_SECRET_KEY?.trim().startsWith("sk_live_")) {
    throw new E2EPreflightError(
      "Refusing to run authenticated E2E tests with a live Clerk secret key.",
    );
  }

  return { mode: "authenticated", baseURL: parsed.origin };
}
