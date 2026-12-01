import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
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

  it("deleteAccount removes every owned row", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    await t.run(async (ctx) => {
      const recipeId = await ctx.db.insert("recipes", {
        userId,
        title: "T",
        sourceUrl: "",
        isFavorite: false,
        ingredients: [],
        instructions: [],
        tags: [],
      });
      await ctx.db.insert("shoppingItems", {
        userId,
        text: "x",
        checked: false,
        recipeId,
      });
      await ctx.db.insert("mealPlans", {
        userId,
        date: "2026-09-14",
        mealType: "dinner",
        recipeId,
        isLeftover: false,
        position: 0,
      });
      const groupId = await ctx.db.insert("recipeGroups", {
        userId,
        name: "Weeknight",
        sortOrder: 1,
        isDefault: false,
      });
      await ctx.db.insert("recipeGroupMembers", { groupId, recipeId });
    });
    const bobId = await t.withIdentity(BOB).mutation(api.users.ensure, {});
    await t.run(async (ctx) => {
      const recipeId = await ctx.db.insert("recipes", {
        userId: bobId,
        title: "Bob's recipe",
        sourceUrl: "",
        isFavorite: false,
        ingredients: [],
        instructions: [],
        tags: [],
      });
      await ctx.db.insert("shoppingItems", {
        userId: bobId,
        text: "Bob's item",
        checked: false,
        recipeId,
      });
      await ctx.db.insert("mealPlans", {
        userId: bobId,
        date: "2026-09-15",
        mealType: "dinner",
        recipeId,
        isLeftover: false,
        position: 0,
      });
    });
    await alice.mutation(api.users.deleteAccount, {});
    const counts = await t.run(async (ctx) => {
      const users = await ctx.db.query("users").collect();
      const recipes = await ctx.db.query("recipes").collect();
      const shopping = await ctx.db.query("shoppingItems").collect();
      const plans = await ctx.db.query("mealPlans").collect();
      const groups = await ctx.db.query("recipeGroups").collect();
      const countOwnedRows = (ownerId: typeof userId) => ({
        users: users.filter((row) => row._id === ownerId).length,
        recipes: recipes.filter((row) => row.userId === ownerId).length,
        shopping: shopping.filter((row) => row.userId === ownerId).length,
        plans: plans.filter((row) => row.userId === ownerId).length,
        groups: groups.filter((row) => row.userId === ownerId).length,
      });
      return {
        alice: countOwnedRows(userId),
        bob: countOwnedRows(bobId),
        members: (await ctx.db.query("recipeGroupMembers").collect()).length,
      };
    });
    expect(counts.alice).toEqual({
      users: 0,
      recipes: 0,
      shopping: 0,
      plans: 0,
      groups: 0,
    });
    expect(counts.bob).toEqual({
      users: 1,
      recipes: 1,
      shopping: 1,
      plans: 1,
      groups: 1,
    });
    expect(counts.members).toBe(0);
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
