import { afterEach, describe, expect, it, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { cleanupRecipeImage, upsertRecipe } from "./migration";
import { ALICE, BOB, makeTest } from "./test.setup";

describe("migration upserts", () => {
  it("upsertGroup adopts an existing default group", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const original = await alice.query(api.recipeGroups.list, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: ALICE.email });
    const id = await t.mutation(internal.migration.upsertGroup, { legacyId: "g-1", userLegacyId: "sb-1", name: "Favorites", sortOrder: 0, isDefault: true });
    const groups = await alice.query(api.recipeGroups.list, {});
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: original[0].id, isDefault: true });
    expect(id).toBe(original[0].id);
    expect(await t.run(async (ctx) => (await ctx.db.get(id))?.legacyId)).toBe("g-1");
  });

  it("dedupeDefaultGroups preserves populated groups and ambiguous defaults", async () => {
    const t = makeTest();
    expect(await t.mutation(internal.migration.dedupeDefaultGroups, { userLegacyId: "missing" })).toBe(0);
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", { clerkId: ALICE.subject, email: ALICE.email }),
    );
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: ALICE.email });
    const group = { userId, name: "Favorites", sortOrder: 0, isDefault: true };
    const populated = await t.run((ctx) => ctx.db.insert("recipeGroups", group));
    const empty = await t.run((ctx) => ctx.db.insert("recipeGroups", group));
    expect(await t.mutation(internal.migration.dedupeDefaultGroups, { userLegacyId: "sb-1" })).toBe(0);
    const recipeId = await t.mutation(internal.migration.upsertRecipe, { legacyId: "r-1", userLegacyId: "sb-1", title: "Pasta", sourceUrl: "", isFavorite: true, ingredients: [], instructions: [], tags: [], createdAt: "2026-02-25T00:00:00Z" });
    await t.run(async (ctx) => {
      await ctx.db.insert("recipeGroupMembers", { groupId: populated, recipeId });
      await ctx.db.insert("recipeGroups", { ...group, legacyId: "g-1" });
    });
    expect(await t.mutation(internal.migration.dedupeDefaultGroups, { userLegacyId: "sb-1" })).toBe(1);
    expect(await t.run((ctx) => ctx.db.get(populated))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.get(empty))).toBeNull();
    const stray = await t.run(async (ctx) => {
      await ctx.db.insert("recipeGroups", { ...group, legacyId: "g-2" });
      return ctx.db.insert("recipeGroups", group);
    });
    expect(await t.mutation(internal.migration.dedupeDefaultGroups, { userLegacyId: "sb-1" })).toBe(0);
    expect(await t.run((ctx) => ctx.db.get(stray))).not.toBeNull();
  });

  it("refuses to replace an already-linked user's legacyId", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    await expect(t.mutation(internal.migration.upsertUser, { legacyId: "sb-2", email: "alice@example.com" })).rejects.toThrow("User alice@example.com is already linked to legacy id sb-1");
    expect((await t.run((ctx) => ctx.db.get(userId)))?.legacyId).toBe("sb-1");
  });

  it("removes omitted recipe notes but retains imageStorageId on rerun", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    const imageStorageId = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    const base = { legacyId: "r-1", userLegacyId: "sb-1", title: "Pasta", sourceUrl: "", isFavorite: true, ingredients: ["a"], instructions: ["b"], tags: ["dinner"], createdAt: "2026-02-25T00:00:00Z" };
    const id = await t.mutation(internal.migration.upsertRecipe, { ...base, notes: "x", imageStorageId });
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ notes: "x", imageStorageId });
    expect(await t.mutation(internal.migration.upsertRecipe, base)).toBe(id);
    const recipe = await t.run((ctx) => ctx.db.get(id));
    expect(recipe).not.toHaveProperty("notes");
    expect(recipe?.imageStorageId).toBe(imageStorageId);
    expect(await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" })).toEqual({ id, imageStorageId });
  });

  it("removes an omitted group icon on rerun", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    const base = { legacyId: "g-1", userLegacyId: "sb-1", name: "Favorites", sortOrder: 0, isDefault: true };
    const id = await t.mutation(internal.migration.upsertGroup, { ...base, icon: "🍜" });
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ icon: "🍜" });
    expect(await t.mutation(internal.migration.upsertGroup, base)).toBe(id);
    expect(await t.run((ctx) => ctx.db.get(id))).not.toHaveProperty("icon");
  });

  it("upsertIssueReportMember is idempotent", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    await t.mutation(internal.migration.upsertIssueReportMember, { userLegacyId: "sb-1" });
    await t.mutation(internal.migration.upsertIssueReportMember, { userLegacyId: "sb-1" });
    expect(await t.run((ctx) => ctx.db.query("issueReportMembers").collect())).toEqual([expect.objectContaining({ userId })]);
  });

  it("upsertTemplate updates the matching user's template for an existing legacyId", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await t.withIdentity(BOB).mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-2", email: BOB.email });
    const base = { legacyId: "t-1", userLegacyId: "sb-1", name: "Weeknight", days: {} };
    const bobTemplate = await t.mutation(internal.migration.upsertTemplate, {
      ...base, userLegacyId: "sb-2", name: "Bob's template",
    });
    const id = await t.mutation(internal.migration.upsertTemplate, base);
    expect(id).not.toBe(bobTemplate);
    expect(await t.mutation(internal.migration.upsertTemplate, { ...base, name: "Weekend" })).toBe(id);
    expect(await t.run((ctx) => ctx.db.query("mealTemplates").collect())).toEqual([
      expect.objectContaining({ _id: bobTemplate, legacyId: "t-1", name: "Bob's template" }),
      expect.objectContaining({ _id: id, legacyId: "t-1", name: "Weekend" }),
    ]);
  });

  it("findRecipeByLegacyId returns the migrated id and image storage id or null", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    const id = await t.mutation(internal.migration.upsertRecipe, { legacyId: "r-1", userLegacyId: "sb-1", title: "Pasta", sourceUrl: "", isFavorite: true, ingredients: ["a"], instructions: ["b"], tags: ["dinner"], createdAt: "2026-02-25T00:00:00Z" });
    expect(await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" })).toEqual({ id });
    expect(await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "unknown" })).toBeNull();
  });

  it("applies the Supabase profile display name on link and on rerun", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com", displayName: "Alice Cooks" });
    expect((await t.run((ctx) => ctx.db.get(userId)))?.displayName).toBe("Alice Cooks");
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com", displayName: "Alice C." });
    expect((await t.run((ctx) => ctx.db.get(userId)))?.displayName).toBe("Alice C.");
    // Omitting it leaves whatever name is already there.
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    expect((await t.run((ctx) => ctx.db.get(userId)))?.displayName).toBe("Alice C.");
  });

  it("imports a user's list rows once and drops links to unmigrated recipes", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    const recipeId = await t.mutation(internal.migration.upsertRecipe, { legacyId: "r-1", userLegacyId: "sb-1", title: "Pasta", sourceUrl: "", isFavorite: false, ingredients: ["a"], instructions: ["b"], tags: [], createdAt: "2026-02-25T00:00:00Z" });

    expect(await t.mutation(internal.migration.upsertShoppingItems, { userLegacyId: "sb-1", items: [
      { text: "milk", checked: true, recipeLegacyId: "r-1" },
      { text: "eggs", checked: false, recipeLegacyId: "gone" },
      { text: "flour", checked: false },
    ] })).toBe(3);
    expect((await alice.query(api.shoppingItems.list, {})).map((i) => [i.text, i.checked, i.recipeId])).toEqual([
      ["milk", true, recipeId],
      ["eggs", false, undefined],
      ["flour", false, undefined],
    ]);
    // Second run: the user already has rows, so nothing is duplicated.
    expect(await t.mutation(internal.migration.upsertShoppingItems, { userLegacyId: "sb-1", items: [{ text: "milk", checked: true }] })).toBe(0);
    expect(await alice.query(api.shoppingItems.list, {})).toHaveLength(3);

    expect(await t.mutation(internal.migration.upsertGroceryItems, { userLegacyId: "sb-1", items: [{ text: "bananas", checked: true }] })).toBe(1);
    expect(await t.mutation(internal.migration.upsertGroceryItems, { userLegacyId: "sb-1", items: [{ text: "bananas", checked: true }] })).toBe(0);
    expect((await alice.query(api.groceryItems.list, {})).map((i) => i.text)).toEqual(["bananas"]);

    // The tick on the unmigrated recipe has nothing to point at and is dropped.
    expect(await t.mutation(internal.migration.upsertCheckedIngredients, { userLegacyId: "sb-1", items: [
      { recipeLegacyId: "r-1", ingredientIndex: 1 },
      { recipeLegacyId: "gone", ingredientIndex: 0 },
    ] })).toBe(1);
    expect(await t.mutation(internal.migration.upsertCheckedIngredients, { userLegacyId: "sb-1", items: [{ recipeLegacyId: "r-1", ingredientIndex: 1 }] })).toBe(0);
    expect(await alice.query(api.checkedIngredients.list, {})).toEqual({ [recipeId]: [1] });
  });

  it("counts only valid text inserted by each internal list import", async () => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: ALICE.email });

    const prefix = "a".repeat(499);
    const args = {
      userLegacyId: "sb-1",
      items: [{ text: " \t", checked: false }, { text: ` ${prefix}😀 `, checked: true }],
    };
    for (const mutation of [internal.migration.upsertShoppingItems, internal.migration.upsertGroceryItems]) {
      expect(await t.mutation(mutation, args)).toBe(1);
      expect(await t.mutation(mutation, args)).toBe(0);
    }
    for (const table of ["shoppingItems", "groceryItems"] as const) {
      expect(await t.run((ctx) => ctx.db.query(table).collect())).toEqual([
        expect.objectContaining({ text: prefix, checked: true }),
      ]);
    }
  });

  it("upserts an issue report by legacyId and leaves an unlinked reporter anonymous", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    const report = { legacyId: "ir-1", reporterEmail: "alice@example.com", title: "Bug", description: "It broke", severity: "high" as const, status: "open" as const };

    const id = await t.mutation(internal.migration.upsertIssueReport, { ...report, reporterLegacyId: "sb-1" });
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ reporterId: userId, reporterEmail: "alice@example.com", legacyId: "ir-1" });
    // Rerun keeps one row and applies the new status.
    expect(await t.mutation(internal.migration.upsertIssueReport, { ...report, reporterLegacyId: "sb-1", status: "resolved" })).toBe(id);
    expect(await t.run((ctx) => ctx.db.query("issueReports").collect())).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("resolved");

    const anon = await t.mutation(internal.migration.upsertIssueReport, { ...report, legacyId: "ir-2", reporterLegacyId: "sb-unlinked" });
    expect(await t.run((ctx) => ctx.db.get(anon))).toMatchObject({ reporterEmail: "alice@example.com" });
    expect((await t.run((ctx) => ctx.db.get(anon)))?.reporterId).toBeUndefined();
  });

  it("links a legacy user by email and is idempotent on legacyId", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    expect(await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "nobody@example.com" })).toBeNull();
    const u1 = await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    const u2 = await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: "alice@example.com" });
    expect(u1).toBe(u2);
    const base = { legacyId: "r-1", userLegacyId: "sb-1", title: "Pasta", sourceUrl: "", isFavorite: true, ingredients: ["a"], instructions: ["b"], tags: ["dinner"], createdAt: "2026-02-25T00:00:00Z" };
    const r1 = await t.mutation(internal.migration.upsertRecipe, base);
    const r2 = await t.mutation(internal.migration.upsertRecipe, { ...base, title: "Pasta v2" });
    expect(r1).toBe(r2);
    expect((await alice.query(api.recipes.list, {}))[0].title).toBe("Pasta v2");
    const g = await t.mutation(internal.migration.upsertGroup, { legacyId: "g-1", userLegacyId: "sb-1", name: "Favorites", sortOrder: 0, isDefault: true });
    await t.mutation(internal.migration.upsertGroupMember, { groupLegacyId: "g-1", recipeLegacyId: "r-1" });
    await t.mutation(internal.migration.upsertGroupMember, { groupLegacyId: "g-1", recipeLegacyId: "r-1" });
    expect((await alice.query(api.recipeGroups.members, {}))[g]).toEqual([r1]);
    expect(await t.mutation(internal.migration.upsertMealPlan, { userLegacyId: "sb-1", recipeLegacyId: "r-1", date: "2026-03-02", mealType: "dinner", isLeftover: false, position: 0 })).toBe(true);
    expect(await t.mutation(internal.migration.upsertMealPlan, { userLegacyId: "sb-1", recipeLegacyId: "r-1", date: "2026-03-02", mealType: "dinner", isLeftover: false, position: 0 })).toBe(false);
  });
});

describe("migration action", () => {
  const base = "https://supabase.example.com";
  const image = `${base}/storage/v1/object/public/recipe-images/pasta.jpg`;
  const recipe = { id: "r-1", user_id: "sb-1", title: "Pasta", image, created_at: "2026-02-25T00:00:00Z" };
  const tables: Record<string, Record<string, unknown>[]> = {
    recipes: [recipe],
    recipe_ingredients: [{ id: "i-2", recipe_id: "r-1", sort_order: 1, text: "salt" }, { id: "i-1", recipe_id: "r-1", sort_order: 0, text: "pasta" }],
    recipe_instructions: [{ id: "s-1", recipe_id: "r-1", sort_order: 0, text: "Boil" }],
    recipe_tags: [{ id: "tag-1", recipe_id: "r-1", tag: "dinner" }],
    recipe_groups: [{ id: "g-1", user_id: "sb-1", name: "Favorites" }],
    recipe_group_members: [{ id: "gm-1", group_id: "g-1", recipe_id: "r-1" }],
    meal_plans: [{ id: "p-1", user_id: "sb-1", recipe_id: "r-1", date: "2026-03-02", meal_type: "dinner" }],
    meal_templates: [{ id: "t-1", user_id: "sb-1", name: "Week", template: { "0": { dinner: [{ recipeId: "r-1" }] } } }],
    issue_report_members: [{ user_id: "sb-1" }],
    profiles: [{ id: "sb-1", email: "alice@example.com", display_name: "Alice Cooks" }],
    shopping_items: [{ id: "si-1", user_id: "sb-1", text: "milk", checked: false, recipe_id: "r-1" }],
    grocery_items: [{ id: "gi-1", user_id: "sb-1", text: "bananas", checked: true, created_at: "2026-02-25T00:00:00Z" }],
    checked_ingredients: [{ id: "ci-1", user_id: "sb-1", recipe_id: "r-1", ingredient_index: 1 }],
    issue_reports: [{ id: "ir-1", reporter_id: "sb-1", reporter_email: "alice@example.com", title: "Bug", description: "It broke", severity: "high", status: "open", created_at: "2026-02-25T00:00:00Z" }],
  };

  function mockSupabase(rows = tables, users = [{ id: "sb-1", email: ALICE.email }]) {
    vi.stubEnv("SUPABASE_URL", base);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
    const imageFetch = vi.fn(() => new Response("image"));
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.href.startsWith(`${base}/storage/v1/object/public/recipe-images/`)) return imageFetch();
      if (url.pathname === "/auth/v1/admin/users") {
        const perPage = Number(url.searchParams.get("per_page"));
        const start = (Number(url.searchParams.get("page") ?? 1) - 1) * perPage;
        return Response.json({ users: users.slice(start, start + perPage) });
      }
      const table = url.pathname.replace("/rest/v1/", "");
      if (!(table in rows)) throw new Error(`Unexpected table ${table}`);
      const offset = Number(new Headers(init?.headers).get("Range")?.split("-")[0] ?? 0);
      if (offset >= rows[table].length && offset > 0) return new Response(null, { status: 416 });
      return Response.json(rows[table].slice(offset, offset + 1000));
    });
    vi.stubGlobal("fetch", fetchMock);
    return { imageFetch, fetchMock };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    [undefined, "secret", ["SUPABASE_URL"]],
    [base, undefined, ["SUPABASE_SERVICE_ROLE_KEY"]],
    [undefined, undefined, ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]],
    [" \t ", " \n ", ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]],
  ] as const)("validates configuration before fetches", async (url, key, missing) => {
    const t = makeTest();
    const { fetchMock } = mockSupabase();
    vi.stubEnv("SUPABASE_URL", url);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", key);
    for (const apply of [false, true]) {
      await expect(t.action(internal.migration.run, { apply, skipUnmatched: false })).rejects.toMatchObject({
        name: "MigrationConfigurationError",
        message: `Missing migration configuration: ${missing.join(", ")}`,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("detects conflicting email claims across auth pages before any dry-run writes", async () => {
    const t = makeTest();
    const userId = await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    const fillers = Array.from({ length: 999 }, (_, i) => ({ id: `unlinked-${i}`, email: `unlinked-${i}@example.com` }));
    mockSupabase(tables, [{ id: "sb-1", email: ALICE.email }, ...fillers, { id: "sb-2", email: ALICE.email.toUpperCase() }]);

    const conflict = "User alice@example.com is already linked to legacy id sb-1";
    await expect(t.action(internal.migration.run, { apply: false, skipUnmatched: true })).rejects.toThrow(conflict);
    expect((await t.run((ctx) => ctx.db.get(userId)))?.legacyId).toBeUndefined();
    await expect(t.action(internal.migration.run, { apply: true, skipUnmatched: true })).rejects.toThrow(conflict);
    expect((await t.run((ctx) => ctx.db.get(userId)))?.legacyId).toBe("sb-1");
  });

  it("resolves a legacy user before a conflicting email link in both modes", async () => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    await t.withIdentity(BOB).mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: ALICE.email });
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-2", email: BOB.email });
    mockSupabase(tables, [{ id: "sb-1", email: BOB.email }]);
    for (const apply of [false, true]) {
      const result = await t.action(internal.migration.run, { apply, skipUnmatched: false });
      expect(result.users).toEqual({ read: 1, linked: 1, unmatched: [] });
      expect(result.mealPlans).toEqual({ read: 1, written: 1, skipped: 0 });
    }
  });

  it("previews same-run and stored meal-plan duplicates using user, date, slot and recipe", async () => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    await t.withIdentity(BOB).mutation(api.users.ensure, {});
    const plan = tables.meal_plans[0];
    const ignored = Array.from({ length: 999 }, (_, i) => ({ ...plan, id: `invalid-${i}`, meal_type: "invalid" }));
    mockSupabase({
      ...tables,
      recipes: [recipe, { ...recipe, id: "r-2", image: null }],
      meal_plans: [
        plan, ...ignored,
        { ...plan, id: "duplicate", position: 2, is_leftover: true },
        { ...plan, id: "other-user", user_id: "sb-2" },
        { ...plan, id: "other-slot", meal_type: "lunch" },
        { ...plan, id: "other-date", date: "2026-03-03" },
        { ...plan, id: "other-recipe", recipe_id: "r-2" },
      ],
    }, [{ id: "sb-1", email: ALICE.email }, { id: "sb-2", email: BOB.email }]);
    const before = { read: 1005, written: 5, skipped: 1 };
    const after = { read: 1005, written: 0, skipped: 6 };
    for (const counts of [before, after]) {
      for (const apply of [false, true]) {
        const result = await t.action(internal.migration.run, { apply, skipUnmatched: false });
        expect(result.mealPlans).toEqual(counts);
      }
    }
    const plans = await t.run((ctx) => ctx.db.query("mealPlans").collect());
    expect(plans).toHaveLength(5);
    expect(plans.every((row) => row.position === 0 && !row.isLeftover)).toBe(true);
  });

  it("reports missing meal-plan recipes in both modes", async () => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    mockSupabase({ ...tables, meal_plans: [{ ...tables.meal_plans[0], recipe_id: "missing" }] });
    for (const apply of [false, true]) {
      await expect(t.action(internal.migration.run, { apply, skipUnmatched: false }))
        .rejects.toThrow("No migrated recipe for legacy id missing");
    }
  });

  it("run dedupes a stray empty default group", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: ALICE.email });
    const id = await t.mutation(internal.migration.upsertGroup, { legacyId: "g-1", userLegacyId: "sb-1", name: "Favorites", sortOrder: 0, isDefault: true });
    await t.run((ctx) => ctx.db.insert("recipeGroups", { userId, name: "Favorites", sortOrder: 0, isDefault: true }));
    mockSupabase({ ...tables, recipe_groups: [{ id: "g-1", user_id: "sb-1", name: "Favorites", sort_order: 0, is_default: true }] });

    const preview = await t.action(internal.migration.run, { apply: false, skipUnmatched: false });
    expect(preview.groups.dedupedDefaults).toBe(0);
    expect((await alice.query(api.recipeGroups.list, {})).filter((g) => g.isDefault)).toHaveLength(2);
    const summary = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect((await alice.query(api.recipeGroups.list, {})).filter((g) => g.isDefault)).toEqual([expect.objectContaining({ id })]);
    expect(summary.groups.dedupedDefaults).toBe(1);
    const second = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect(second.groups.dedupedDefaults).toBe(0);
  });

  it("retries failed images on rerun, preserves stored images, and remaps templates", async () => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    const { imageFetch } = mockSupabase();
    imageFetch.mockReturnValueOnce(new Response(null, { status: 503 }));
    const first = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect(first.images).toEqual({ copied: 0, failed: ["r-1: 503"] });
    expect(first.templates).toEqual({ read: 1, written: 1, droppedEntries: 0 });
    const existing = await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" });
    expect(existing?.imageStorageId).toBeUndefined();
    const preview = await t.action(internal.migration.run, { apply: false, skipUnmatched: false });
    expect(preview.images).toEqual({ copied: 1, failed: [] });
    expect(imageFetch).toHaveBeenCalledTimes(1);
    const second = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect(second.images).toEqual({ copied: 1, failed: [] });
    const stored = await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" });
    expect(stored?.id).toBe(existing?.id);
    expect(stored?.imageStorageId).toBeDefined();
    expect(await t.run((ctx) => ctx.db.query("recipes").collect())).toEqual([
      expect.objectContaining({ ingredients: ["pasta", "salt"], instructions: ["Boil"], tags: ["dinner"] }),
    ]);
    expect(await t.run((ctx) => ctx.db.query("mealTemplates").collect())).toEqual([
      expect.objectContaining({ days: { "0": { breakfast: [], lunch: [], dinner: [{ recipeId: stored?.id, isLeftover: false, position: 0 }], snack: [] } } }),
    ]);
    for (const apply of [false, true]) {
      expect((await t.action(internal.migration.run, { apply, skipUnmatched: false })).images).toEqual({ copied: 0, failed: [] });
    }
    expect(imageFetch).toHaveBeenCalledTimes(2);
    expect(await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" })).toEqual(stored);
  });

  it.each([false, true])("preserves the upsert error after image cleanup (cleanup fails: %s)", async (cleanupFails) => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    const { imageFetch } = mockSupabase({ ...tables, recipes: [recipe, { ...recipe, id: "r-2" }] });
    // convex-test invokes the registered functions through these runtime handlers.
    const recipeMutation = upsertRecipe as typeof upsertRecipe & {
      _handler: (ctx: MutationCtx, args: FunctionArgs<typeof internal.migration.upsertRecipe>) => Promise<Id<"recipes">>;
    };
    const cleanupMutation = cleanupRecipeImage as typeof cleanupRecipeImage & {
      _handler: (ctx: MutationCtx, args: FunctionArgs<typeof internal.migration.cleanupRecipeImage>) => Promise<void>;
    };
    const persistRecipe = recipeMutation._handler;
    const upsertError = new Error("Forced recipe upsert failure");
    vi.spyOn(recipeMutation, "_handler").mockImplementation(async (ctx, args) => {
      if (args.legacyId === "r-1") return persistRecipe(ctx, args);
      expect(args.imageStorageId).toBeDefined();
      expect(await ctx.db.system.get(args.imageStorageId!)).not.toBeNull();
      throw upsertError;
    });
    const cleanupError = new Error("Forced image cleanup failure");
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    if (cleanupFails) vi.spyOn(cleanupMutation, "_handler").mockRejectedValueOnce(cleanupError);

    await expect(t.action(internal.migration.run, { apply: true, skipUnmatched: false })).rejects.toThrow(upsertError.message);
    expect(imageFetch).toHaveBeenCalledTimes(2);
    const existing = await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" });
    expect(existing?.imageStorageId).toBeDefined();
    expect(await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-2" })).toBeNull();
    // Also cover an uncertain upsert result where the recipe already references the file.
    await t.mutation(internal.migration.cleanupRecipeImage, { storageId: existing!.imageStorageId! });
    const storage = await t.run((ctx) => ctx.db.system.query("_storage").collect());
    expect(storage).toContainEqual(expect.objectContaining({ _id: existing?.imageStorageId }));
    expect(storage).toHaveLength(cleanupFails ? 2 : 1);
    if (cleanupFails) expect(logError).toHaveBeenCalledWith("Migration recipe image cleanup failed", "r-2", cleanupError);
    else expect(logError).not.toHaveBeenCalled();
  });

  it.each([false, true])("normalizes mixed templates and counts each missing reference (partial: %s)", async (partial) => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    const legacyUuid = "ea3cfe1c-b123-4555-9c20-56c5b1ee404e";
    const priorLegacyId = "stored-only";
    const oldRecipe = { legacyId: priorLegacyId, userLegacyId: "sb-1", title: "Already imported", sourceUrl: "", isFavorite: false, ingredients: [], instructions: [], tags: [], createdAt: "" };
    let storedOnly;
    if (partial) {
      await t.mutation(internal.migration.upsertUser, { legacyId: "sb-1", email: ALICE.email });
      storedOnly = await t.mutation(internal.migration.upsertRecipe, oldRecipe);
    }
    mockSupabase({
      ...tables,
      recipes: [recipe, { ...recipe, id: legacyUuid, image: null }],
      meal_templates: [
        { ...tables.meal_templates[0], template: {
          "0": {
            breakfast: legacyUuid, leftovers: { breakfast: true, dinner: true },
            lunch: "unmapped-string",
            dinner: [
              { recipeId: "r-1", isLeftover: false, position: 7 }, { recipeId: legacyUuid },
              { recipeId: "missing" }, { recipeId: "missing", position: 2 }, { recipeId: priorLegacyId },
              null, false, "r-1", {}, { recipeId: "" }, { recipeId: " " }, { recipeId: 1 },
            ],
            snack: null, extra: "ignored",
          },
          "1": null,
          "2": "primitive",
          "3": { breakfast: "", lunch: [], snack: " " },
        } },
        { ...tables.meal_templates[0], id: "empty-after-drop", template: { "6": { dinner: "missing" } } },
      ],
    });
    const expected = { read: 2, written: 2, droppedEntries: partial ? 4 : 5 };
    for (const apply of [false, true]) {
      expect((await t.action(internal.migration.run, { apply, skipUnmatched: false })).templates).toEqual(expected);
    }
    const getRecipeId = async (legacyId: string) => (await t.query(internal.migration.findRecipeByLegacyId, { legacyId }))?.id;
    const [modernId, legacyId] = await Promise.all([getRecipeId("r-1"), getRecipeId(legacyUuid)]);
    const empty = { breakfast: [], lunch: [], dinner: [], snack: [] };
    expect(await t.run((ctx) => ctx.db.query("mealTemplates").collect())).toEqual([
      expect.objectContaining({ days: {
        "0": {
          ...empty,
          breakfast: [{ recipeId: legacyId, isLeftover: true, position: 0 }],
          dinner: [
            { recipeId: modernId, isLeftover: false, position: 7 },
            { recipeId: legacyId, isLeftover: false, position: 0 },
            ...(storedOnly ? [{ recipeId: storedOnly, isLeftover: false, position: 0 }] : []),
          ],
        },
        "1": empty, "2": empty, "3": empty,
      } }),
      expect.objectContaining({ days: { "6": empty } }),
    ]);
  });

  it.each([false, true])("logs only completed 25-recipe batches (apply: %s)", async (apply) => {
    const t = makeTest();
    await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const mode = apply ? "apply" : "dry run";
    const lines = [25, 50].map((count) => `Migration ${mode}: ${count} recipes processed`);
    for (const count of [24, 25, 50]) {
      log.mockClear();
      mockSupabase({
        ...tables,
        recipes: [
          { ...recipe, id: "unlinked", user_id: "sb-2" },
          ...Array.from({ length: count }, (_, i) => ({ ...recipe, id: `r-${i + 1}`, image: null })),
        ],
      }, [{ id: "sb-1", email: ALICE.email }, { id: "sb-2", email: BOB.email }]);
      const summary = await t.action(internal.migration.run, { apply, skipUnmatched: true });
      expect(summary.recipes).toEqual({ read: count + 1, written: count });
      expect(log.mock.calls).toEqual(lines.slice(0, Math.floor(count / 25)).map((line) => [line]));
    }
  });

  it("imports lists, checked ingredients, issue reports and the profile display name", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const userId = await alice.mutation(api.users.ensure, {});
    mockSupabase();
    const summary = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect(summary.shoppingItems).toEqual({ read: 1, written: 1, skippedBlank: 0, truncated: 0 });
    expect(summary.groceryItems).toEqual({ read: 1, written: 1, skippedBlank: 0, truncated: 0 });
    expect(summary.checkedIngredients).toEqual({ read: 1, written: 1 });
    expect(summary.issueReports).toEqual({ read: 1, written: 1 });

    expect((await t.run((ctx) => ctx.db.get(userId)))?.displayName).toBe("Alice Cooks");
    const recipeId = (await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" }))?.id;
    expect((await alice.query(api.shoppingItems.list, {})).map((i) => [i.text, i.checked, i.recipeId])).toEqual([["milk", false, recipeId]]);
    expect((await alice.query(api.groceryItems.list, {})).map((i) => [i.text, i.checked])).toEqual([["bananas", true]]);
    expect(await alice.query(api.checkedIngredients.list, {})).toEqual({ [recipeId!]: [1] });
    expect(await t.run((ctx) => ctx.db.query("issueReports").collect())).toEqual([
      expect.objectContaining({ legacyId: "ir-1", reporterId: userId, reporterEmail: "alice@example.com", title: "Bug", severity: "high", status: "open" }),
    ]);

    // Rerun: the per-user imports are skipped and the report is upserted.
    const second = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect(second.shoppingItems).toEqual({ read: 1, written: 0, skippedBlank: 0, truncated: 0 });
    expect(second.groceryItems).toEqual({ read: 1, written: 0, skippedBlank: 0, truncated: 0 });
    expect(second.checkedIngredients).toEqual({ read: 1, written: 0 });
    expect(await alice.query(api.shoppingItems.list, {})).toHaveLength(1);
    expect(await alice.query(api.groceryItems.list, {})).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("issueReports").collect())).toHaveLength(1);
  });

  it("sanitizes both lists and counts eligible corrections again on rerun", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const full = "a".repeat(500);
    const beforePair = "b".repeat(499);
    const beforeSpace = "c".repeat(499);
    const rows = [
      { text: " \t", checked: true },
      { text: 123 }, { text: null }, {},
      { text: ` ${full} `, checked: true, recipe_id: "r-1" },
      { text: `${full}d`, recipe_id: "gone" },
      { text: `${beforePair}😀`, checked: true },
      { text: `${beforeSpace} d` },
      { text: null, user_id: "unlinked" },
    ].map((row, i) => ({ id: `item-${i}`, user_id: "sb-1", ...row }));
    mockSupabase({ ...tables, shopping_items: rows, grocery_items: rows });
    for (const [apply, written] of [[false, 4], [true, 4], [true, 0], [false, 4]] as const) {
      const result = await t.action(internal.migration.run, { apply, skipUnmatched: false });
      const counts = { read: 9, written, skippedBlank: 4, truncated: 3 };
      expect(result.shoppingItems).toEqual(counts);
      expect(result.groceryItems).toEqual(counts);
    }
    const recipeId = (await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" }))?.id;
    expect((await alice.query(api.shoppingItems.list, {})).map((item) => [item.text, item.checked, item.recipeId])).toEqual([
      [full, true, recipeId], [full, false, undefined], [beforePair, true, undefined], [beforeSpace, false, undefined],
    ]);
    expect((await alice.query(api.groceryItems.list, {})).map((item) => [item.text, item.checked])).toEqual([
      [full, true], [full, false], [beforePair, true], [beforeSpace, false],
    ]);
  });

  it("counts eligible images in dry run without writing or fetching images", async () => {
    const t = makeTest();
    const userId = await t.withIdentity(ALICE).mutation(api.users.ensure, {});
    const groups = await t.run((ctx) => ctx.db.query("recipeGroups").collect());
    const { imageFetch } = mockSupabase({ ...tables, recipes: [recipe, { ...recipe, id: "r-2", image: "https://external.example.com/image.jpg" }, { ...recipe, id: "r-3", image: null }] });
    const summary = await t.action(internal.migration.run, { apply: false, skipUnmatched: false });
    expect(summary.users).toEqual({ read: 1, linked: 1, unmatched: [] });
    expect(summary.recipes).toEqual({ read: 3, written: 3 });
    expect(summary.images).toEqual({ copied: 1, failed: [] });
    expect(imageFetch).not.toHaveBeenCalled();
    expect((await t.run((ctx) => ctx.db.get(userId)))?.legacyId).toBeUndefined();
    await t.run(async (ctx) => {
      for (const table of ["recipes", "recipeGroupMembers", "mealPlans", "mealTemplates", "issueReportMembers", "shoppingItems", "groceryItems", "checkedIngredients", "issueReports"] as const) {
        expect(await ctx.db.query(table).collect()).toEqual([]);
      }
      expect(await ctx.db.query("recipeGroups").collect()).toEqual(groups);
      expect(await ctx.db.system.query("_storage").collect()).toEqual([]);
    });
  });

  it("excludes unmatched users in both modes and retains the apply-mode error", async () => {
    const t = makeTest();
    const { imageFetch } = mockSupabase();
    const preview = await t.action(internal.migration.run, { apply: false, skipUnmatched: false });
    const applied = await t.action(internal.migration.run, { apply: true, skipUnmatched: true });
    expect(preview).toEqual(applied);
    expect(preview.users).toEqual({ read: 1, linked: 0, unmatched: ["alice@example.com"] });
    for (const counts of [preview.recipes, preview.groups, preview.groupMembers, preview.mealPlans, preview.templates, preview.issueMembers, preview.shoppingItems, preview.groceryItems, preview.checkedIngredients]) {
      expect(counts).toMatchObject({ read: 1, written: 0 });
    }
    expect(preview.images).toEqual({ copied: 0, failed: [] });
    expect(imageFetch).not.toHaveBeenCalled();
    await expect(t.action(internal.migration.run, { apply: true, skipUnmatched: false })).rejects.toThrow("Unmatched Supabase users: alice@example.com");
  });

  it("uses deterministic pagination orders and ends pagination on HTTP 416", async () => {
    const t = makeTest();
    const { fetchMock } = mockSupabase({ ...tables, recipes: Array.from({ length: 1000 }, (_, i) => ({ ...recipe, id: `r-${i}` })) });
    const summary = await t.action(internal.migration.run, { apply: false, skipUnmatched: false });
    expect(summary.recipes.read).toBe(1000);
    const requests = fetchMock.mock.calls.map(([input, init]) => ({ url: new URL(String(input)), range: new Headers(init?.headers).get("Range") }));
    const orders: Record<string, string> = {
      recipes: "created_at,id", recipe_ingredients: "sort_order,id", recipe_instructions: "sort_order,id", recipe_tags: "id",
      recipe_groups: "sort_order,id", recipe_group_members: "id", meal_plans: "date,id", meal_templates: "created_at,id", issue_report_members: "user_id",
      profiles: "id", shopping_items: "id", grocery_items: "created_at,id", checked_ingredients: "id", issue_reports: "created_at,id",
    };
    for (const [table, order] of Object.entries(orders)) {
      expect(requests.filter((r) => r.url.pathname === `/rest/v1/${table}`).map((r) => r.url.searchParams.get("order"))).toEqual(table === "recipes" ? [order, order] : [order]);
    }
    expect(requests.filter((r) => r.url.pathname === "/rest/v1/recipes").map((r) => r.range)).toEqual(["0-999", "1000-1999"]);
  });

  it("recoverImages recovers only missing bucket images and preserves post-cutover recipe edits", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});

    const r1 = { ...recipe, id: "r-1", title: "Legacy Pasta", image: `${base}/storage/v1/object/public/recipe-images/r1.jpg` };
    const r2 = { ...recipe, id: "r-2", title: "Legacy Soup", image: `${base}/storage/v1/object/public/recipe-images/r2.jpg` };
    const r3 = { ...recipe, id: "r-3", title: "Legacy Salad", image: `${base}/storage/v1/object/public/recipe-images/r3.jpg` };

    const { imageFetch } = mockSupabase({
      ...tables,
      recipes: [r1, r2, r3],
      recipe_ingredients: [
        { id: "i-1", recipe_id: "r-1", text: "pasta", sort_order: 0 },
        { id: "i-2", recipe_id: "r-2", text: "broth", sort_order: 0 },
        { id: "i-3", recipe_id: "r-3", text: "lettuce", sort_order: 0 },
      ],
      recipe_instructions: [
        { id: "s-1", recipe_id: "r-1", text: "Boil", sort_order: 0 },
        { id: "s-2", recipe_id: "r-2", text: "Simmer", sort_order: 0 },
        { id: "s-3", recipe_id: "r-3", text: "Toss", sort_order: 0 },
      ],
      recipe_tags: [],
      recipe_group_members: [],
      meal_plans: [],
      meal_templates: [],
      shopping_items: [],
      grocery_items: [],
      checked_ingredients: [],
    });

    // Initial cutover: r-1 succeeds, r-2 and r-3 image downloads fail with 503.
    imageFetch
      .mockReturnValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
      .mockReturnValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(new Response(null, { status: 503 }));

    const cutover = await t.action(internal.migration.run, { apply: true, skipUnmatched: false });
    expect(cutover.images).toEqual({ copied: 1, failed: ["r-2: 503", "r-3: 503"] });

    const id1 = (await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-1" }))!.id;
    const id2 = (await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-2" }))!.id;
    const id3 = (await t.query(internal.migration.findRecipeByLegacyId, { legacyId: "r-3" }))!.id;
    const originalStorage1 = (await t.run((ctx) => ctx.db.get(id1)))?.imageStorageId;
    expect(originalStorage1).toBeDefined();

    // Post-cutover edits in Convex:
    // - r-1 (has stored image) gets edited fields
    // - r-2 (missing stored image) ALSO gets edited fields
    // - r-3 (missing stored image) has its image explicitly removed by the user
    await alice.mutation(api.recipes.update, {
      id: id1,
      updates: { title: "Edited Pasta", notes: "Post-cutover note", ingredients: ["fresh pasta"] },
    });
    await alice.mutation(api.recipes.update, {
      id: id2,
      updates: { title: "Edited Soup", notes: "Extra garlic", ingredients: ["rich broth", "garlic"] },
    });
    await alice.mutation(api.images.setRecipeImage, { id: id3, image: null });

    // Dry run counts only r-2 and performs no fetches or writes.
    const dryRun = await t.action(internal.migration.recoverImages, { apply: false });
    expect(dryRun).toEqual({ read: 3, copied: 1, skipped: 2, failed: [] });
    expect(imageFetch).toHaveBeenCalledTimes(3);

    // Apply mode recovers ONLY r-2's missing image and preserves all post-cutover edits.
    const recovered = await t.action(internal.migration.recoverImages, { apply: true });
    expect(recovered).toEqual({ read: 3, copied: 1, skipped: 2, failed: [] });
    expect(imageFetch).toHaveBeenCalledTimes(4);

    const doc1 = await t.run((ctx) => ctx.db.get(id1));
    const doc2 = await t.run((ctx) => ctx.db.get(id2));
    const doc3 = await t.run((ctx) => ctx.db.get(id3));

    expect(doc1).toMatchObject({
      title: "Edited Pasta",
      notes: "Post-cutover note",
      ingredients: ["fresh pasta"],
      imageStorageId: originalStorage1,
    });
    expect(doc2).toMatchObject({
      title: "Edited Soup",
      notes: "Extra garlic",
      ingredients: ["rich broth", "garlic"],
    });
    expect(doc2?.imageStorageId).toBeDefined();
    expect(doc3?.image).toBeUndefined();
    expect(doc3?.imageStorageId).toBeUndefined();

    // Subsequent recovery run is a no-op.
    const repeat = await t.action(internal.migration.recoverImages, { apply: true });
    expect(repeat).toEqual({ read: 3, copied: 0, skipped: 3, failed: [] });
    expect(imageFetch).toHaveBeenCalledTimes(4);
  });
});
