import type { NextConfig } from "next";

const remotePatterns: NonNullable<NextConfig["images"]>["remotePatterns"] = [
  {
    protocol: "https",
    hostname: "**.convex.cloud",
  },
  {
    protocol: "https",
    hostname: "**.convex.site",
  },
];

const configuredConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (configuredConvexUrl) {
  try {
    const parsed = new URL(configuredConvexUrl);
    if (
      parsed.protocol === "https:" &&
      !parsed.hostname.endsWith(".convex.cloud") &&
      !parsed.hostname.endsWith(".convex.site")
    ) {
      remotePatterns.push({ protocol: "https", hostname: parsed.hostname });
    }
  } catch {
    // Ignore malformed NEXT_PUBLIC_CONVEX_URL
  }
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingIncludes: {
    // Playwright loads runtime files such as browsers.json dynamically, which
    // Next's tracer can miss when packaging the scrape function for Vercel.
    "/api/scrape": ["./node_modules/playwright-core/**/*"],
  },
  images: {
    // Restrict /_next/image to Convex storage hosts so the optimizer cannot be
    // abused as an open proxy. Unpersisted external URLs render with plain <img>.
    remotePatterns,
    minimumCacheTTL: 60,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Clerk's strict CSP in src/proxy.ts sets a per-request nonce (R3-6).
          // Only static security headers remain here.
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
