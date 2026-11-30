import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import { ALICE, BOB, makeTest } from "./test.setup";

const recipe = { title: "Rice", ingredients: ["1 cup rice"], instructions: ["Cook"], sourceUrl: "", tags: [] };

describe("shopping recipe provenance", () => {
  it("merges only within a recipe and retains manual, checked and other recipe contributions", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const first = await alice.mutation(api.recipes.create, recipe);
    const second = await alice.mutation(api.recipes.create, recipe);
    await alice.mutation(api.shoppingItems.add, { text: "1 cup rice" });
    await alice.mutation(api.shoppingItems.addMany, { items: [{ text: "1 cup rice", recipeId: first }] });
    await alice.mutation(api.shoppingItems.addIngredients, { recipeId: first, ingredients: ["2 cups rice"] });
    await alice.mutation(api.shoppingItems.addIngredients, { recipeId: second, ingredients: ["4 cups rice"] });
    await alice.mutation(api.shoppingItems.addBack, { items: [{ text: "5 cups rice", checked: true, recipeId: first }] });
    expect((await alice.query(api.shoppingItems.list, {})).map(({ text, recipeId, checked }) => ({ text, recipeId, checked }))).toEqual([
      { text: "1 cup rice", recipeId: undefined, checked: false },
      { text: "3 cups rice", recipeId: first, checked: false },
      { text: "4 cups rice", recipeId: second, checked: false },
      { text: "5 cups rice", recipeId: first, checked: true },
    ]);
    await alice.mutation(api.recipes.remove, { id: first });
    expect((await alice.query(api.shoppingItems.list, {})).map((item) => item.text)).toEqual(["1 cup rice", "4 cups rice"]);
  });

  it("rejects stale or foreign source references without changing survivors", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    const deleted = await alice.mutation(api.recipes.create, recipe);
    const foreign = await bob.mutation(api.recipes.create, recipe);
    await alice.mutation(api.recipes.remove, { id: deleted });
    await alice.mutation(api.shoppingItems.add, { text: "Keep me" });
    for (const recipeId of [deleted, foreign]) {
      await expect(alice.mutation(api.shoppingItems.addIngredients, { recipeId, ingredients: ["1 cup rice"] })).rejects.toThrow();
      await expect(alice.mutation(api.shoppingItems.addMany, { items: [{ text: "1 cup rice", recipeId }] })).rejects.toThrow();
      for (const mutation of [api.shoppingItems.addBack, api.shoppingItems.restore]) {
        await expect(alice.mutation(mutation, { items: [{ text: "Manual snapshot", checked: false }, { text: "1 cup rice", checked: false, recipeId }] })).rejects.toThrow();
      }
    }
    expect((await alice.query(api.shoppingItems.list, {})).map((item) => item.text)).toEqual(["Keep me"]);
  });
});

it("refreshes only selected dates across overlapping generations and preserves checked servings", async () => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.users.ensure, {});
  const rice = await alice.mutation(api.recipes.create, recipe);
  const milk = await alice.mutation(api.shoppingItems.add, { text: "milk" });
  await alice.mutation(api.shoppingItems.toggle, { id: milk });
  await alice.mutation(api.shoppingItems.addMany, { items: [{ text: "old list entry", recipeId: rice }] });
  const tuesday = "2026-12-01";
  const wednesday = "2026-12-02";
  for (const date of [tuesday, wednesday]) {
    await alice.mutation(api.mealPlans.assign, { date, mealType: "dinner", recipeId: rice, isLeftover: false });
  }
  const generate = (dates: string[]) => alice.mutation(api.shoppingItems.generate, { dates });
  const list = () => alice.query(api.shoppingItems.list, {});
  await Promise.all([generate([tuesday]), generate([tuesday, wednesday])]);
  const combined = (await list()).filter((r) => r.planned);
  expect(combined.map((r) => r.text)).toEqual(["2 cups rice"]);
  await generate([tuesday]);
  expect((await list()).filter((r) => r.planned)).toEqual(combined);

  const [item] = await t.run((ctx) => ctx.db.query("shoppingItems").filter((q) => q.eq(q.field("text"), "2 cups rice")).collect());
  await alice.mutation(api.shoppingItems.toggle, { id: item._id });
  await alice.mutation(api.mealPlans.assign, { date: tuesday, mealType: "lunch", recipeId: rice, isLeftover: false });
  await generate([tuesday]);
  expect((await list()).map((r) => [r.text, r.checked])).toEqual([
    ["milk", true], ["old list entry", false], ["2 cups rice", true], ["1 cup rice", false],
  ]);
  await alice.mutation(api.mealPlans.clearDates, { dates: [tuesday] });
  await generate([tuesday]);
  const remaining = (await list()).filter((r) => r.planned);
  expect(remaining).toEqual([expect.objectContaining({ id: item._id, checked: true, text: "1 cup rice" })]);
  await alice.mutation(api.shoppingItems.clearChecked, {});
  const snapshot = { recipeId: rice, text: remaining[0].text, checked: true, planned: remaining[0].planned };
  await alice.mutation(api.shoppingItems.addBack, { items: [snapshot] });
  await generate([wednesday]);
  await alice.mutation(api.shoppingItems.addBack, { items: [snapshot] });
  expect((await list()).filter((r) => r.planned)).toEqual([expect.objectContaining({ checked: true, text: "1 cup rice" })]);
});

it("refreshes a replaced meal without mixing package lines, direct additions, or another user's list", async () => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  const bob = t.withIdentity(BOB);
  await alice.mutation(api.users.ensure, {});
  await bob.mutation(api.users.ensure, {});
  const date = "2026-12-01";
  const packed = "1 (14 oz) can tomatoes";
  const sauce = await alice.mutation(api.recipes.create, { ...recipe, ingredients: [packed, packed] });
  const rice = await alice.mutation(api.recipes.create, recipe);
  const dinner = { date, mealType: "dinner" as const, isLeftover: false };
  const list = () => alice.query(api.shoppingItems.list, {});
  const generate = () => alice.mutation(api.shoppingItems.generate, { dates: [date] });
  await alice.mutation(api.mealPlans.assign, { ...dinner, recipeId: sauce });
  await bob.mutation(api.shoppingItems.add, { text: "keep mine" });
  await generate();
  const twoCans = await list();
  expect(twoCans.map((r) => r.text)).toEqual([packed, packed]);
  await generate();
  expect(await list()).toEqual(twoCans);
  await alice.mutation(api.shoppingItems.addIngredients, { recipeId: sauce, ingredients: [packed] });
  await alice.mutation(api.mealPlans.remove, { date, mealType: "dinner", recipeId: sauce });
  await alice.mutation(api.mealPlans.assign, { ...dinner, recipeId: rice });
  await generate();
  expect((await list()).map((r) => [r.text, Boolean(r.planned)])).toEqual([[packed, false], ["1 cup rice", true]]);
  expect((await bob.query(api.shoppingItems.list, {})).map((r) => r.text)).toEqual(["keep mine"]);
  const before = await list();
  await alice.mutation(api.shoppingItems.restore, { items: [{ text: "1 cup rice", checked: false, recipeId: rice }] });
  expect(await list()).toEqual(before);
});
