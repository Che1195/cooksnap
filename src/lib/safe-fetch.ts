// ---------------------------------------------------------------------------
// Shared SSRF error types, IPv4/IPv6 blocklist helpers, and bounded response
// body readers used by recipe scraping and image persistence.
// ---------------------------------------------------------------------------

/** Regex patterns matching private / reserved IPv4 ranges. */
const BLOCKED_IPV4_PATTERNS = [
  /^0\.\d+\.\d+\.\d+$/, // 0.0.0.0/8
  /^127\.\d+\.\d+\.\d+$/, // 127.0.0.0/8
  /^10\.\d+\.\d+\.\d+$/, // 10.0.0.0/8
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/, // 172.16.0.0/12
  /^192\.168\.\d+\.\d+$/, // 192.168.0.0/16
  /^169\.254\.\d+\.\d+$/, // 169.254.0.0/16
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/, // 100.64.0.0/10 — CGNAT (RFC 6598), used by cloud providers for internal endpoints
  /^192\.0\.2\.\d+$/,     // 192.0.2.0/24 — TEST-NET-1 (RFC 5737)
  /^198\.51\.100\.\d+$/,  // 198.51.100.0/24 — TEST-NET-2 (RFC 5737)
  /^203\.0\.113\.\d+$/,   // 203.0.113.0/24 — TEST-NET-3 (RFC 5737)
  /^198\.1[89]\.\d+\.\d+$/,  // 198.18.0.0/15 — Benchmark testing (RFC 2544)
  /^(24\d|25[0-5])\.\d+\.\d+\.\d+$/, // 240.0.0.0/4 — Reserved (RFC 1112)
];

/** Sentinel error so callers can distinguish SSRF blocks from other failures. */
export class SSRFError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SSRFError";
  }
}

export class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Response too large (max ${Math.round(maxBytes / (1024 * 1024))} MB).`);
    this.name = "PayloadTooLargeError";
  }
}

/** Check whether a single IP address falls in a blocked range. */
export function isBlockedIP(ip: string): boolean {
  // Strip IPv4-mapped IPv6 prefix (e.g. ::ffff:127.0.0.1 → 127.0.0.1)
  const normalized = ip.replace(/^::ffff:/i, "");

  // Check IPv4 blocked ranges
  for (const pattern of BLOCKED_IPV4_PATTERNS) {
    if (pattern.test(normalized)) return true;
  }

  // IPv6 loopback / unspecified
  if (normalized === "::1" || ip === "::1" || normalized === "::" || ip === "::") return true;

  // IPv6 private ranges: fc00::/7 (unique local) and fe80::/10 (link-local)
  if (
    /^fc/i.test(ip) ||
    /^fd/i.test(ip) ||
    /^fe[89abcdef]/i.test(ip)
  ) {
    return true;
  }

  return false;
}

/**
 * Read a response body as raw bytes, enforcing a maximum byte size.
 * Checks Content-Length first, then streams with a hard cap.
 */
export async function readBytesWithLimit(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    return new Uint8Array(0);
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      reader.cancel();
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** Read a response body as text, enforcing a maximum byte size. */
export async function readBodyWithLimit(
  response: Response,
  maxBytes: number
): Promise<string> {
  return new TextDecoder().decode(await readBytesWithLimit(response, maxBytes));
}
