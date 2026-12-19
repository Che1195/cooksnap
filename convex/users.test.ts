import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import { ALICE, BOB, makeTest } from "./test.setup";
import { signServerProof } from "../src/lib/server-proof";

const SERVER_SECRET = "test-convex-server-secret-users";

beforeEach(() => {
  vi.stubEnv("CONVEX_SERVER_SECRET", SERVER_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("users", () => {
  it("ensure creates the user and one Favorites group on first sign-in", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const id1 = await alice.mutation(api.users.ensure, {});
    const groups = await alice.query(api.recipeGroups.list, {});
    expect(groups).toEqual([
      expect.objectContaining({ name: "Favorites", sortOrder: 0, isDefault: true }),
    ]);
    const id2 = await alice.mutation(api.users.ensure, {});
    expect(id1).toBe(id2);
    expect(await alice.query(api.recipeGroups.list, {})).toEqual(groups);
    const me = await alice.query(api.users.current, {});
    expect(me?.email).toBe("alice@example.com");
  });

  it("ensure adds Favorites to an existing user without a default group", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", { clerkId: ALICE.subject, email: ALICE.email }),
    );
    const customGroupId = await t.run((ctx) =>
      ctx.db.insert("recipeGroups", {
        userId,
        name: "Weeknight",
        sortOrder: 1,
        isDefault: false,
      }),
    );

    expect(await alice.mutation(api.users.ensure, {})).toBe(userId);
    const groups = await alice.query(api.recipeGroups.list, {});
    expect(groups).toEqual([
      expect.objectContaining({ name: "Favorites", sortOrder: 0, isDefault: true }),
      expect.objectContaining({ id: customGroupId, name: "Weeknight", isDefault: false }),
    ]);
  });

  it("ensure preserves an existing migrated default group", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const groupId = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: ALICE.subject, email: ALICE.email });
      return ctx.db.insert("recipeGroups", {
        userId,
        legacyId: "legacy-group",
        name: "My favorites",
        sortOrder: 2,
        isDefault: true,
      });
    });

    await alice.mutation(api.users.ensure, {});
    expect(await alice.query(api.recipeGroups.list, {})).toEqual([
      expect.objectContaining({ id: groupId, name: "My favorites", sortOrder: 2, isDefault: true }),
    ]);
  });

  it("current is null when signed out or not provisioned", async () => {
    const t = makeTest();
    expect(await t.query(api.users.current, {})).toBeNull();
    expect(await t.withIdentity(BOB).query(api.users.current, {})).toBeNull();
  });

  it("defaults review on and persists each user's preference independently", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    expect((await alice.query(api.users.current, {}))?.reviewBeforeSaving).toBe(
      true,
    );
    await alice.mutation(api.users.updateImportPreference, {
      reviewBeforeSaving: false,
    });
    expect((await alice.query(api.users.current, {}))?.reviewBeforeSaving).toBe(
      false,
    );
    expect((await bob.query(api.users.current, {}))?.reviewBeforeSaving).toBe(
      true,
    );
    await alice.mutation(api.users.ensure, {});
    expect((await alice.query(api.users.current, {}))?.reviewBeforeSaving).toBe(
      false,
    );
    await expect(
      t.mutation(api.users.updateImportPreference, {
        reviewBeforeSaving: false,
      }),
    ).rejects.toThrow();
  });

  it("deleteAccount removes every owned row and preserves the other user's rows", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const aliceId = await alice.mutation(api.users.ensure, {});
    const bobId = await t.withIdentity(BOB).mutation(api.users.ensure, {});

    const seedOwnedRows = (userId: Id<"users">) => t.run(async (ctx) => {
      const group = await ctx.db.query("recipeGroups")
        .withIndex("by_user", (q) => q.eq("userId", userId)).unique();
      if (!group) throw new Error("Expected a Favorites group from users.ensure");
      const recipeId = await ctx.db.insert("recipes", {
        userId,
        title: "Rice",
        sourceUrl: "",
        isFavorite: false,
        ingredients: ["rice"],
        instructions: ["Cook"],
        tags: [],
      });
      const dinner = { recipeId, isLeftover: false, position: 0 };
      const listItem = { userId, text: "rice", checked: false };

      const pendingBlobId = await ctx.storage.store(new Blob(["pending"]));
      return {
        users: userId,
        recipes: recipeId,
        recipeGroups: group._id,
        recipeGroupMembers: await ctx.db.insert("recipeGroupMembers", { groupId: group._id, recipeId }),
        shoppingItems: await ctx.db.insert("shoppingItems", { ...listItem, recipeId }),
        groceryItems: await ctx.db.insert("groceryItems", listItem),
        checkedIngredients: await ctx.db.insert("checkedIngredients", { userId, recipeId, ingredientIndex: 0 }),
        mealPlans: await ctx.db.insert("mealPlans", { ...dinner, userId, date: "2026-09-14", mealType: "dinner" }),
        mealTemplates: await ctx.db.insert("mealTemplates", {
          userId,
          name: "Weeknight",
          days: { "0": { breakfast: [], lunch: [], dinner: [dinner], snack: [] } },
        }),
        issueReportMembers: await ctx.db.insert("issueReportMembers", { userId }),
        importAttempts: await ctx.db.insert("importAttempts", {
          userId, idempotencyKey: "import-1", month: "2026-09", reservedMicros: 100,
        }),
        pendingImageUploads: await ctx.db.insert("pendingImageUploads", {
          userId,
          storageId: pendingBlobId,
        }),
        imageUploadAttempts: await ctx.db.insert("imageUploadAttempts", {
          userId,
        }),
      } satisfies { [Table in Exclude<TableNames, "issueReports" | "importBudgets" | "accountDeletions">]: Id<Table> };
    });

    const aliceRows = await seedOwnedRows(aliceId);
    const bobRows = await seedOwnedRows(bobId);
    const budget = { month: "2026-09", reservedMicros: 200 };
    const budgetId = await t.run((ctx) => ctx.db.insert("importBudgets", budget));
    const before = await t.run((ctx) => Promise.all(
      Object.values(bobRows).map((id) => ctx.db.get(id)),
    ));

    await alice.mutation(api.users.deleteAccount, {});

    await t.run(async (ctx) => {
      for (const [table, id] of Object.entries(aliceRows)) {
        expect(await ctx.db.get(id), `Alice's ${table} row`).toBeNull();
      }
      for (const [index, [table, id]] of Object.entries(bobRows).entries()) {
        expect(before[index], `Bob's seeded ${table} row`).not.toBeNull();
        expect(await ctx.db.get(id), `Bob's ${table} row`).toEqual(before[index]);
      }
      expect(await ctx.db.get(budgetId)).toMatchObject(budget);
    });
  });

  it("deleteAccount anonymizes only the deleted user's issue reports", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    const bobId = await bob.mutation(api.users.ensure, {});
    const report = { title: "Broken", description: "It broke", severity: "high" } as const;
    const aliceReport = await alice.mutation(api.issueReports.create, report);
    const bobReport = await bob.mutation(api.issueReports.create, report);
    const legacyReport = await t.run((ctx) => ctx.db.insert("issueReports", {
      ...report, status: "open", reporterEmail: ALICE.email,
    }));

    await alice.mutation(api.users.deleteAccount, {});

    const anonymized = await t.run((ctx) => ctx.db.get(aliceReport));
    expect(anonymized).toMatchObject(report);
    expect(anonymized).not.toHaveProperty("reporterId");
    expect(anonymized).not.toHaveProperty("reporterEmail");
    expect(await t.run((ctx) => ctx.db.get(bobReport))).toMatchObject({
      reporterId: bobId, reporterEmail: BOB.email,
    });
    expect(await t.run((ctx) => ctx.db.get(legacyReport))).toMatchObject({
      reporterEmail: ALICE.email,
    });
  });

  it("blocks reprovisioning and writes across sessions while account deletion is pending and completes idempotently", async () => {
    const t = makeTest();
    const session1 = t.withIdentity(ALICE);
    const session2 = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);

    await session1.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    await session1.mutation(api.recipes.create, {
      title: "Soup",
      image: null,
      ingredients: ["water"],
      instructions: ["boil"],
      sourceUrl: "",
      tags: [],
    });

    // Session 1 initiates deletion (Clerk deletion is still in flight / pending).
    const firstDelete = await session1.mutation(api.users.deleteAccount, {});
    expect(firstDelete).toEqual({ deleted: true, status: "pending" });

    const pendingRecord = await t.run((ctx) =>
      ctx.db
        .query("accountDeletions")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", ALICE.subject))
        .unique(),
    );
    expect(pendingRecord).toMatchObject({
      clerkId: ALICE.subject,
      status: "pending",
      requestedAt: expect.any(Number),
      dataPurgedAt: expect.any(Number),
    });

    // Session 2 cannot reprovision or perform ordinary writes while deletion is pending.
    await expect(session2.mutation(api.users.ensure, {})).rejects.toThrow("Account deletion in progress");
    await expect(
      session2.mutation(api.recipes.create, {
        title: "Ghost",
        image: null,
        ingredients: ["air"],
        instructions: ["none"],
        sourceUrl: "",
        tags: [],
      }),
    ).rejects.toThrow("Account deletion in progress");
    await expect(
      session2.mutation(api.users.updateDisplayName, { displayName: "Ghost" }),
    ).rejects.toThrow("Account deletion in progress");
    await expect(
      session2.mutation(api.shoppingItems.add, { text: "ghost milk" }),
    ).rejects.toThrow("Account deletion in progress");
    expect(await session2.query(api.users.current, {})).toBeNull();
    expect(await session2.query(api.users.isIssueMember, {})).toBe(false);

    // No Alice data was recreated; Bob remains completely unaffected.
    const aliceUsers = await t.run((ctx) =>
      ctx.db
        .query("users")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", ALICE.subject))
        .collect(),
    );
    expect(aliceUsers).toHaveLength(0);
    expect((await bob.query(api.users.current, {}))?.email).toBe(BOB.email);

    // Retrying deleteAccount after a simulated Clerk failure is idempotent.
    expect(await session1.mutation(api.users.deleteAccount, {})).toEqual({
      deleted: true,
      status: "pending",
    });

    // Completing deletion requires a valid server proof.
    await expect(
      session1.mutation(api.users.completeAccountDeletion, { serverProof: "0".repeat(64) }),
    ).rejects.toThrow("Unauthorized server deletion completion");

    const proof = await signServerProof(
      "account:complete-deletion",
      ALICE.subject,
      ALICE.subject,
      SERVER_SECRET,
    );
    expect(
      await session1.mutation(api.users.completeAccountDeletion, { serverProof: proof }),
    ).toEqual({ completed: true });

    const completedRecord = await t.run((ctx) =>
      ctx.db
        .query("accountDeletions")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", ALICE.subject))
        .unique(),
    );
    expect(completedRecord).toMatchObject({
      clerkId: ALICE.subject,
      status: "completed",
      completedAt: expect.any(Number),
    });

    // Even a lingering token from session 2 after completion cannot reprovision.
    await expect(session2.mutation(api.users.ensure, {})).rejects.toThrow("Account deletion in progress");
  });
});
