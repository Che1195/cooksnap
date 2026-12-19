/**
 * Shared HMAC-SHA256 proof helper for server-controlled Convex mutations.
 *
 * Uses Web Crypto (`crypto.subtle`) only so it runs identically in both
 * Next.js route handlers (Node.js) and Convex mutations (V8/edge runtime).
 */

const encoder = new TextEncoder();

export type ServerProofAction =
  | "import:reserve"
  | "import:release"
  | "image:upload-url"
  | "image:register"
  | "account:complete-deletion";

export function getServerProofSecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const secret = env.CONVEX_SERVER_SECRET?.trim();
  return secret && secret.length > 0 ? secret : null;
}

function proofMessage(
  action: ServerProofAction,
  subject: string,
  resourceId: string,
): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(`${action}\0${subject}\0${resourceId}`);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  return new Uint8Array(buffer);
}

async function importHmacKey(
  secret: string,
  usage: "sign" | "verify",
): Promise<CryptoKey> {
  const secretBytes = encoder.encode(secret);
  const keyBuffer = new ArrayBuffer(secretBytes.byteLength);
  new Uint8Array(keyBuffer).set(secretBytes);
  return crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const buffer = new ArrayBuffer(32);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function signServerProof(
  action: ServerProofAction,
  subject: string,
  resourceId: string,
  secret: string,
): Promise<string> {
  const key = await importHmacKey(secret, "sign");
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    proofMessage(action, subject, resourceId),
  );
  return bytesToHex(new Uint8Array(signature));
}

export async function verifyServerProof(
  action: ServerProofAction,
  subject: string,
  resourceId: string,
  proof: string,
  secret: string | null,
): Promise<boolean> {
  if (!secret) return false;
  const signature = hexToBytes(proof);
  if (!signature) return false;
  const key = await importHmacKey(secret, "verify");
  return crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    proofMessage(action, subject, resourceId),
  );
}
