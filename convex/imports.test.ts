import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { ALICE, BOB, makeTest } from "./test.setup";
import { signServerProof } from "../src/lib/server-proof";

const SERVER_SECRET = "test-convex-server-secret-for-imports";

beforeEach(() => {
  vi.stubEnv("CONVEX_SERVER_SECRET", SERVER_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("capture admission and server-controlled shared budget reservation", () => {
  it("requires a provisioned authenticated user", async () => {
    const t = makeTest();
    await expect(
      t.mutation(api.imports.admit, { importId: "abcdefghijklmnop" }),
    ).rejects.toThrow();
    await expect(
      t
        .withIdentity(ALICE)
        .mutation(api.imports.admit, { importId: "abcdefghijklmnop" }),
    ).rejects.toThrow();
  });

  it("direct client admission does not consume the shared monthly budget", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});

    expect(
      (await alice.mutation(api.imports.admit, { importId: "abcdefghijklmnop" })).allowed,
    ).toBe(true);
    expect(
      (await alice.mutation(api.imports.admit, { importId: "abcdefghijklmnop" })).reason,
    ).toBe("duplicate");

    // Shared budget must remain untouched until server-controlled analysis reservation runs.
    expect(
      await t.run((ctx) => ctx.db.query("importBudgets").collect()),
    ).toHaveLength(0);
  });

  it("blocks direct client calls to reserveAnalysis and releaseAnalysis without a valid server proof", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    await alice.mutation(api.imports.admit, { importId: "abcdefghijklmnop" });

    // Forged proof, wrong action proof, and another user's proof must all fail.
    await expect(
      alice.mutation(api.imports.reserveAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: "0".repeat(64),
      }),
    ).rejects.toThrow("Unauthorized server reservation");

    const bobProof = await signServerProof(
      "import:reserve",
      BOB.subject,
      "abcdefghijklmnop",
      SERVER_SECRET,
    );
    await expect(
      alice.mutation(api.imports.reserveAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: bobProof,
      }),
    ).rejects.toThrow("Unauthorized server reservation");

    expect(
      await t.run((ctx) => ctx.db.query("importBudgets").collect()),
    ).toHaveLength(0);

    // Valid server proof reserves the fixed amount once and prevents duplicate reservation.
    const aliceReserveProof = await signServerProof(
      "import:reserve",
      ALICE.subject,
      "abcdefghijklmnop",
      SERVER_SECRET,
    );
    expect(
      await alice.mutation(api.imports.reserveAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: aliceReserveProof,
      }),
    ).toEqual({ allowed: true, reason: "reserved", retryAfter: 0 });
    expect(
      await alice.mutation(api.imports.reserveAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: aliceReserveProof,
      }),
    ).toEqual({ allowed: false, reason: "duplicate", retryAfter: 0 });
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query("importBudgets").unique())?.reservedMicros,
      ),
    ).toBe(98_000);

    // Direct client cannot release the reservation using the reserve proof or a forged proof.
    await expect(
      alice.mutation(api.imports.releaseAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: aliceReserveProof,
      }),
    ).rejects.toThrow("Unauthorized server reservation");
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query("importBudgets").unique())?.reservedMicros,
      ),
    ).toBe(98_000);
  });

  it("releases unused reservations idempotently and refuses re-reservation of a released attempt", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await alice.mutation(api.imports.admit, { importId: "abcdefghijklmnop" });

    const reserveProof = await signServerProof(
      "import:reserve",
      ALICE.subject,
      "abcdefghijklmnop",
      SERVER_SECRET,
    );
    const releaseProof = await signServerProof(
      "import:release",
      ALICE.subject,
      "abcdefghijklmnop",
      SERVER_SECRET,
    );

    expect(
      (
        await alice.mutation(api.imports.reserveAnalysis, {
          importId: "abcdefghijklmnop",
          serverProof: reserveProof,
        })
      ).allowed,
    ).toBe(true);
    expect(
      await alice.mutation(api.imports.releaseAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: releaseProof,
      }),
    ).toEqual({ released: true });
    // Second release is a safe no-op and never underflows.
    expect(
      await alice.mutation(api.imports.releaseAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: releaseProof,
      }),
    ).toEqual({ released: false });
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query("importBudgets").unique())?.reservedMicros,
      ),
    ).toBe(0);
    // Released attempt cannot be re-reserved.
    expect(
      await alice.mutation(api.imports.reserveAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: reserveProof,
      }),
    ).toEqual({ allowed: false, reason: "duplicate", retryAfter: 0 });
  });

  it("enforces the global monthly ceiling atomically across concurrent admitted requests", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});

    // Room for exactly two reservations (2 * 98_000 = 196_000 <= 200_000 remaining).
    await t.run((ctx) =>
      ctx.db.insert("importBudgets", {
        month: new Date().toISOString().slice(0, 7),
        reservedMicros: 4_800_000,
      }),
    );

    // Admit four concurrent requests (two per user) before any reserveAnalysis runs.
    const jobs = [
      { client: alice, subject: ALICE.subject, importId: "concurrent-a-0001" },
      { client: alice, subject: ALICE.subject, importId: "concurrent-a-0002" },
      { client: bob, subject: BOB.subject, importId: "concurrent-b-0001" },
      { client: bob, subject: BOB.subject, importId: "concurrent-b-0002" },
    ];
    for (const job of jobs) {
      expect((await job.client.mutation(api.imports.admit, { importId: job.importId })).allowed).toBe(true);
    }

    const results = await Promise.all(
      jobs.map(async (job) => {
        const serverProof = await signServerProof(
          "import:reserve",
          job.subject,
          job.importId,
          SERVER_SECRET,
        );
        return job.client.mutation(api.imports.reserveAnalysis, {
          importId: job.importId,
          serverProof,
        });
      }),
    );

    expect(results.filter((r) => r.allowed)).toHaveLength(2);
    expect(results.filter((r) => !r.allowed && r.reason === "budget")).toHaveLength(2);
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query("importBudgets").unique())?.reservedMicros,
      ),
    ).toBe(4_996_000);
  });

  it("fails admission early without recording an attempt when budget is already exhausted", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await t.run((ctx) =>
      ctx.db.insert("importBudgets", {
        month: new Date().toISOString().slice(0, 7),
        reservedMicros: 4_999_000,
      }),
    );
    expect(
      (
        await alice.mutation(api.imports.admit, {
          importId: "abcdefghijklmnop",
        })
      ).reason,
    ).toBe("budget");
    expect(
      await t.run((ctx) => ctx.db.query("importAttempts").collect()),
    ).toHaveLength(0);
  });

  it("limits each user to three attempts per minute", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    for (let i = 0; i < 3; i++)
      expect(
        (
          await alice.mutation(api.imports.admit, {
            importId: `abcdefghijklmnop${i}`,
          })
        ).allowed,
      ).toBe(true);
    expect(
      (
        await alice.mutation(api.imports.admit, {
          importId: "abcdefghijklmnop3",
        })
      ).reason,
    ).toBe("rate");
  });

  it("fails closed when CONVEX_SERVER_SECRET is not configured", async () => {
    vi.stubEnv("CONVEX_SERVER_SECRET", "");
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await alice.mutation(api.imports.admit, { importId: "abcdefghijklmnop" });
    await expect(
      alice.mutation(api.imports.reserveAnalysis, {
        importId: "abcdefghijklmnop",
        serverProof: "0".repeat(64),
      }),
    ).rejects.toThrow("Server reservation is not configured");
  });
});
