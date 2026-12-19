import { describe, expect, it } from "vitest";
import {
  getServerProofSecret,
  signServerProof,
  verifyServerProof,
} from "./server-proof";

describe("server-proof", () => {
  const secret = "test-convex-server-secret-32-bytes-minimum";

  it("signs and verifies a matching proof", async () => {
    const proof = await signServerProof("import:reserve", "user_1", "import_1234567890", secret);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(
      await verifyServerProof("import:reserve", "user_1", "import_1234567890", proof, secret),
    ).toBe(true);
  });

  it("rejects mismatched action, subject, resourceId, secret, or malformed proofs", async () => {
    const proof = await signServerProof("import:reserve", "user_1", "import_1234567890", secret);
    expect(
      await verifyServerProof("import:release", "user_1", "import_1234567890", proof, secret),
    ).toBe(false);
    expect(
      await verifyServerProof("import:reserve", "user_2", "import_1234567890", proof, secret),
    ).toBe(false);
    expect(
      await verifyServerProof("import:reserve", "user_1", "import_other12345", proof, secret),
    ).toBe(false);
    expect(
      await verifyServerProof("import:reserve", "user_1", "import_1234567890", proof, "wrong-secret"),
    ).toBe(false);
    expect(
      await verifyServerProof("import:reserve", "user_1", "import_1234567890", proof, null),
    ).toBe(false);
    expect(
      await verifyServerProof("import:reserve", "user_1", "import_1234567890", "not-hex", secret),
    ).toBe(false);
  });

  it("reads and trims CONVEX_SERVER_SECRET", () => {
    expect(getServerProofSecret({})).toBeNull();
    expect(getServerProofSecret({ CONVEX_SERVER_SECRET: "   " })).toBeNull();
    expect(getServerProofSecret({ CONVEX_SERVER_SECRET: "  abc  " })).toBe("abc");
  });
});
