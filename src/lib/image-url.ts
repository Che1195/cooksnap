/**
 * Returns true when `src` is hosted on an origin allowed by Next.js's
 * `/_next/image` optimizer (same-origin paths or Convex storage hosts).
 * External recipe URLs that have not yet been persisted into Convex storage
 * render with a plain `<img>` so Next.js never proxies arbitrary remote hosts.
 */
export function isOptimizedImageUrl(src: string): boolean {
  if (!src) return false;
  if (src.startsWith("/") && !src.startsWith("//")) return true;
  let parsed: URL;
  try {
    parsed = new URL(src);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host.endsWith(".convex.cloud") || host.endsWith(".convex.site")) {
    return true;
  }
  const configured = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (configured) {
    try {
      const configuredUrl = new URL(configured);
      if (
        configuredUrl.protocol === "https:" &&
        configuredUrl.hostname.toLowerCase() === host
      ) {
        return true;
      }
    } catch {
      // Ignore malformed env value
    }
  }
  return false;
}
