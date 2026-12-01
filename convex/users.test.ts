import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import { ALICE, BOB, makeTest } from "./test.setup";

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
      } satisfies { [Table in Exclude<TableNames, "issueReports" | "importBudgets">]: Id<Table> };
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
});
