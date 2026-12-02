import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { portionTolerance } from "./lib/plannedShopping";
import { ALICE, BOB, makeTest } from "./test.setup";
import { parseIngredient } from "../src/lib/ingredient-parser";
import type { ShoppingItem } from "../src/types";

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
      await expect(alice.mutation(api.shoppingItems.restore, { items: [{ text: "Manual snapshot", checked: false }, { text: "1 cup rice", checked: false, recipeId }] })).rejects.toThrow();
    }
    await expect(alice.mutation(api.shoppingItems.addBack, { items: [
      { text: "Manual snapshot", checked: false },
      { text: "1 cup rice", checked: false, recipeId: foreign },
    ] })).rejects.toThrow("Recipe not found");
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
  const saved = await alice.mutation(api.shoppingItems.clearChecked, {});
  await generate([wednesday]);
  await alice.mutation(api.shoppingItems.addBack, { items: saved });
  await alice.mutation(api.shoppingItems.addBack, { items: saved });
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

it("undo after regeneration restores only still-planned servings and their purchased quantities", async () => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.users.ensure, {});
  const rice = await alice.mutation(api.recipes.create, recipe);
  const pasta = await alice.mutation(api.recipes.create, { ...recipe, ingredients: ["1 cup pasta"] });
  const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
  const assign = (date: string, recipeId: typeof rice) =>
    alice.mutation(api.mealPlans.assign, { date, mealType: "dinner", recipeId, isLeftover: false });
  for (const date of dates) await assign(date, rice);
  const generate = () => alice.mutation(api.shoppingItems.generate, { dates });
  await generate();
  const checkedRow = await t.run((ctx) => ctx.db.query("shoppingItems").unique());
  await alice.mutation(api.shoppingItems.toggle, { id: checkedRow!._id });
  const saved = await alice.mutation(api.shoppingItems.clearChecked, {});

  await alice.mutation(api.mealPlans.clearDates, { dates: dates.slice(0, 2) });
  await assign(dates[0], pasta);
  await alice.mutation(api.mealPlans.assign, { date: dates[2], mealType: "lunch", recipeId: rice, isLeftover: false });
  await generate();
  const undo = () => alice.mutation(api.shoppingItems.addBack, { items: saved });
  await undo();
  await undo();
  const rows = await alice.query(api.shoppingItems.list, {});
  expect(rows.map(({ text, checked, planned }) => [text, checked, planned?.servings])).toEqual(expect.arrayContaining([
    ["1 cup pasta", false, [dates[0] + "/dinner/0"]],
    ["1 cup rice", true, [dates[2] + "/dinner/0"]],
    ["1 cup rice", false, [dates[2] + "/lunch/0"]],
  ]));
  expect(rows).toHaveLength(3);
});

it.each(["clear", "clearChecked"] as const)("%s returns exactly the rows the server removed", async (action) => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.users.ensure, {});
  await alice.mutation(api.shoppingItems.add, { text: "existing" });
  const staleView = await alice.query(api.shoppingItems.list, {});
  const late = await alice.mutation(api.shoppingItems.add, { text: "new in another tab" });
  await alice.mutation(api.shoppingItems.toggle, { id: late });
  const saved = await alice.mutation(api.shoppingItems[action], {});
  expect(staleView).toHaveLength(1);
  expect(saved.map((row) => row.text)).toEqual(action === "clear" ? ["existing", "new in another tab"] : ["new in another tab"]);
  await alice.mutation(api.shoppingItems.addBack, { items: saved });
  const rows = await alice.query(api.shoppingItems.list, {});
  expect(rows.map(({ text, checked }) => [text, checked])).toEqual([["existing", false], ["new in another tab", true]]);
});

it.each(["clear", "clearChecked"] as const)("%s undo skips a deleted recipe and restores surviving groceries", async (action) => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.users.ensure, {});
  const deleted = await alice.mutation(api.recipes.create, recipe);
  const kept = await alice.mutation(api.recipes.create, recipe);
  const date = "2026-12-01";
  await alice.mutation(api.shoppingItems.addMany, { items: [{ text: "old item", recipeId: deleted }] });
  await alice.mutation(api.shoppingItems.add, { text: "milk" });
  await alice.mutation(api.mealPlans.assign, { date, mealType: "dinner", recipeId: kept, isLeftover: false });
  await alice.mutation(api.shoppingItems.generate, { dates: [date] });
  for (const row of await t.run((ctx) => ctx.db.query("shoppingItems").collect())) {
    await alice.mutation(api.shoppingItems.toggle, { id: row._id });
  }
  await alice.mutation(api.shoppingItems.add, { text: "bread" });
  const snapshot = await alice.mutation(api.shoppingItems[action], {});
  await alice.mutation(api.recipes.remove, { id: deleted });
  await alice.mutation(api.shoppingItems.addBack, { items: snapshot });
  const rows = await alice.query(api.shoppingItems.list, {});
  expect(rows).toHaveLength(3);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: "milk", checked: true }),
    expect.objectContaining({ text: "bread", checked: false }),
    expect.objectContaining({ recipeId: kept, checked: true, planned: { ingredient: "1 cup rice", servings: [date + "/dinner/0"] } }),
  ]));
});

const tue = "2026-12-01";
const thu = "2026-12-03";
const dinner = "dinner" as const;
const tuesdayServing = tue + "/dinner/0";
const thursdayServing = thu + "/dinner/0";
const week = [tue, thu];

async function plannedFixture(ingredients = recipe.ingredients, dates = [tue]) {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  const userId = await alice.mutation(api.users.ensure, {});
  const recipeId = await alice.mutation(api.recipes.create, { ...recipe, ingredients });
  for (const date of dates) {
    await alice.mutation(api.mealPlans.assign, { recipeId, date, mealType: dinner, isLeftover: false });
  }
  return {
    t, alice, recipeId,
    generate: (dates = [tue]) => alice.mutation(api.shoppingItems.generate, { dates }),
    list: () => alice.query(api.shoppingItems.list, {}),
    toggle: (id: string) => alice.mutation(api.shoppingItems.toggle, { id: id as Id<"shoppingItems"> }),
    edit: (...ingredients: string[]) => alice.mutation(api.recipes.update, { id: recipeId, updates: { ingredients } }),
    seed: (ingredient: string, checked: boolean, start: number, end: number, servings = [tuesdayServing]) =>
      t.run((ctx) => ctx.db.insert("shoppingItems", {
        userId, recipeId, checked, text: ingredient, planned: { ingredient, servings, portion: { start, end } },
      })),
  };
}

function portions(rows: ShoppingItem[], serving = tuesdayServing) {
  return rows.flatMap(({ checked, planned }) => planned?.servings.includes(serving)
    ? [{ checked, start: planned.portion?.start ?? 0, end: planned.portion?.end ?? parseIngredient(planned.ingredient).quantity }]
    : []).sort((a, b) => a.start - b.start).map(({ checked, start, end }) => [checked, start, end]);
}

describe("planned quantity changes", () => {
  it("keeps the checked ID through a spelling edit and exposes each increase", async () => {
    const { edit, generate, list, toggle } = await plannedFixture();
    await generate();
    const [initial] = await list();
    await toggle(initial.id);
    await edit("1 CUP Rice.");
    await generate();
    const spelled = await list();
    expect(spelled).toEqual([expect.objectContaining({ id: initial.id, text: "1 CUP Rice.", checked: true })]);
    await generate();
    expect(await list()).toEqual(spelled);
    for (const demand of [1.5, 2]) {
      await edit(`${demand} cups Rice.`);
      await generate();
      expect(portions(await list())).toEqual([[true, 0, 1], [false, 1, demand]]);
      expect((await list())[0].id).toBe(initial.id);
    }

    const delta = (await list()).find((r) => !r.checked)!;
    await toggle(delta.id);
    await generate();
    expect(portions(await list())).toEqual([[true, 0, 2]]);
    await edit("3/4 cup rice");
    await generate();
    expect(await list()).toEqual([expect.objectContaining({ checked: true, text: "3/4 cup rice" })]);
    await generate();
    expect(portions(await list())).toEqual([[true, 0, 0.75]]);
  });

  it.each([8, 16])("converts %i checked ounces to pounds", async (oz) => {
    const { edit, generate, list, toggle } = await plannedFixture([`${oz} oz rice`]);
    await generate();
    const [initial] = await list();
    await toggle(initial.id);
    await edit("1 lb rice");
    await generate();
    const converted = await list();
    expect(converted.map(({ checked, text }) => [checked, text])).toEqual(oz === 16
      ? [[true, "1 lb rice"]] : [[true, "1/2 lb rice"], [false, "1/2 lb rice"]]);
    expect(converted[0].id).toBe(initial.id);
    await generate();
    expect(await list()).toEqual(converted);
  });

  it.each([true, false])("isolates credit per date (Thursday checked: %s)", async (thursdayChecked) => {
    const { edit, generate, list, toggle } = await plannedFixture(recipe.ingredients, week);
    await generate();
    const [tuesday] = await list();
    await toggle(tuesday.id);
    await generate(week);
    const thursday = (await list()).find((r) => r.planned?.servings.includes(thursdayServing))!;
    if (thursdayChecked) await toggle(thursday.id);
    await edit("2 cups rice");
    await generate();
    expect(portions(await list())).toEqual([[true, 0, 1], [false, 1, 2]]);
    expect(portions(await list(), thursdayServing)).toEqual([[thursdayChecked, 0, 1]]);
    expect((await list()).find((r) => r.id === thursday.id)?.text).toBe("1 cup rice");

    await generate(week);
    const expanded = await list();
    expect(portions(expanded)).toEqual([[true, 0, 1], [false, 1, 2]]);
    expect(portions(expanded, thursdayServing)).toEqual(thursdayChecked
      ? [[true, 0, 1], [false, 1, 2]] : [[false, 0, 2]]);
    await generate();
    expect(await list()).toEqual(expanded);
  });

  it("keeps a checked tail on shrink and exposes a new delta when growing again", async () => {
    const { alice, edit, generate, list, seed } = await plannedFixture(["2 cups rice"]);
    const checked = await seed("2 cups rice", true, 1, 2);
    await seed("2 cups rice", false, 0, 1);
    await edit("1 cup rice");
    await generate();
    expect(await list()).toEqual([expect.objectContaining({ id: checked, text: "1 cup rice", checked: true })]);
    await edit("2 cups rice");
    await generate();
    expect(portions(await list())).toEqual([[true, 0, 1], [false, 1, 2]]);
    await alice.mutation(api.shoppingItems.uncheckAll, {});
    await generate();
    expect(portions(await list())).toEqual([[false, 0, 2]]);
  });

  it("keeps an unquantified spelling edit checked and resets changed requirements", async () => {
    const { alice, edit, generate, list, toggle } = await plannedFixture(["Milk"]);
    await generate();
    const [initial] = await list();
    await toggle(initial.id);
    await edit("milk.");
    await generate();
    expect(await list()).toEqual([expect.objectContaining({ id: initial.id, text: "milk.", checked: true })]);
    for (const text of ["2 cups milk", "2 cups stock"]) {
      await edit(text);
      await generate();
      const [item] = await list();
      expect(item).toMatchObject({ text, checked: false });
      await toggle(item.id);
    }
    const [stock] = await list();
    await alice.mutation(api.shoppingItems.updateText, { id: stock.id as Id<"shoppingItems">, text: "my own stock" });
    await generate();
    expect(await list()).toEqual([
      expect.objectContaining({ id: stock.id, text: "my own stock", checked: true }),
      expect.objectContaining({ text: "2 cups stock", checked: false }),
    ]);
  });

  it.each([
    ["1 (14 oz) can tomatoes", "1 (28 oz) can tomatoes"],
    ["1-2 cups rice", "2-3 cups rice"],
  ])("uses literal identity for %s", async (ingredient, updated) => {
    const { alice, edit, generate, list, recipeId, toggle } = await plannedFixture([ingredient], week);
    await generate(week);
    const before = await list();
    for (const row of before) await toggle(row.id);
    const checked = await list();
    await generate(week);
    expect(await list()).toEqual(checked);
    await edit(updated);
    await generate();
    expect(await list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: before[1].id, text: ingredient, checked: true }),
      expect.objectContaining({ text: updated, checked: false }),
    ]));
    await alice.mutation(api.mealPlans.setLeftover, { recipeId, date: tue, mealType: dinner, isLeftover: true });
    await generate();
    expect(await list()).toEqual([checked[1]]);
  });
});

describe("dated clear and Undo", () => {
  it.each([
    ["clear", false], ["clear", true], ["clearChecked", false], ["clearChecked", true],
  ] as const)("%s retains purchases against edited demand (intervening generation: %s)", async (clear, otherTab) => {
    const { t, alice, edit, generate, list, recipeId, toggle } = await plannedFixture(recipe.ingredients, week);
    const bob = t.withIdentity(BOB);
    await bob.mutation(api.users.ensure, {});
    await bob.mutation(api.shoppingItems.add, { text: "another user’s milk" });
    const otherRows = await bob.query(api.shoppingItems.list, {});
    await generate();
    const [item] = await list();
    await toggle(item.id);
    await alice.mutation(api.shoppingItems.addMany, { items: [
      { text: "direct recipe addition", recipeId }, { text: "direct recipe addition", recipeId },
    ] });
    for (const row of await list()) if (!row.planned) await toggle(row.id);
    const saved = await alice.mutation(api.shoppingItems[clear], {});
    expect(saved.filter((r) => !r.planned).map((r) => r.undoSourceId)).toHaveLength(2);
    expect(new Set(saved.filter((r) => !r.planned).map((r) => r.undoSourceId)).size).toBe(2);
    expect(saved.find((r) => r.planned)).toMatchObject({
      checked: true, planned: { ingredient: "1 cup rice", servings: [tuesdayServing] },
    });
    await edit("1.5 cups rice");
    if (otherTab) await generate(week);
    await alice.mutation(api.shoppingItems.addBack, { items: saved });
    const after = await list();
    expect(after).toHaveLength(otherTab ? 5 : 4);
    expect(portions(after, thursdayServing)).toEqual(otherTab ? [[false, 0, 1.5]] : []);
    expect(portions(after)).toEqual([[true, 0, 1], [false, 1, 1.5]]);
    await alice.mutation(api.shoppingItems.addBack, { items: saved });
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
    expect(await bob.query(api.shoppingItems.list, {})).toEqual(otherRows);
  });

  it("merges overlapping stored coverage once and keeps the same IDs on Undo replay", async () => {
    const { alice, generate, list, seed } = await plannedFixture(["2 cups rice"]);
    await seed("2 cups rice", true, 0, 1);
    await seed("2 cups rice", true, 0.5, 1.5);
    await seed("2 cups rice", false, 1, 2);
    const items = await alice.mutation(api.shoppingItems.clear, {});
    const undo = () => alice.mutation(api.shoppingItems.addBack, { items });
    await undo();
    const after = await list();
    expect(portions(after)).toEqual([[true, 0, 1.5], [false, 1.5, 2]]);
    await undo();
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });

  it("combines independently projected DB and snapshot credit after a shrink", async () => {
    const { alice, edit, generate, list, seed, toggle } = await plannedFixture(["2 cups rice"]);
    const retained = await seed("2 cups rice", false, 0, 0.5);
    await seed("2 cups rice", false, 0.5, 1);
    await seed("2 cups rice", true, 1, 2);
    const items = await alice.mutation(api.shoppingItems.clearChecked, {});
    await toggle(retained);
    await edit("1.5 cups rice");
    const undo = () => alice.mutation(api.shoppingItems.addBack, { items });
    await undo();
    const after = await list();
    expect(after).toEqual([expect.objectContaining({
      id: retained, text: "1.5 cups rice", checked: true,
      planned: { ingredient: "1.5 cups rice", servings: [tuesdayServing] },
    })]);
    await undo();
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });

  it("keeps disconnected open portions on growth and restores the saved prefix", async () => {
    const { alice, edit, generate, list, seed, toggle } = await plannedFixture(["2 cups rice"]);
    await seed("2 cups rice", true, 0, 1);
    const surviving = await seed("2 cups rice", false, 1, 2);
    const items = await alice.mutation(api.shoppingItems.clearChecked, {});
    await toggle(surviving);
    await edit("3 cups rice");
    await generate();
    const grown = await list();
    expect(portions(grown)).toEqual([[false, 0, 1], [true, 1, 2], [false, 2, 3]]);
    expect(grown.find((r) => r.checked)?.id).toBe(surviving);
    expect(grown.map((r) => r.text)).toEqual(["1 cup rice", "1 cup rice", "1 cup rice"]);
    await generate();
    expect(await list()).toEqual(grown);
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(portions(after)).toEqual([[true, 0, 2], [false, 2, 3]]);
    expect(after.map((r) => r.text)).toEqual(["2 cups rice", "1 cup rice"]);
    await alice.mutation(api.shoppingItems.addBack, { items });
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });

  it("matches distinct snapshot and DB spellings independently, leaving the other date on its row", async () => {
    const live = "2 cups Green Onion";
    const competitor = "1 cup Green-Onions.";
    const { alice, generate, list, recipeId, seed } = await plannedFixture([live, competitor], week);
    const prior = "2 cups GREEN ONIONS?";
    const retained = await seed(prior, true, 0, 1, [tuesdayServing, thursdayServing]);
    const exact = await seed(competitor, true, 0, 1);
    const items = [
      { recipeId, text: "green onion", checked: true,
        planned: { ingredient: "2 cups green onion!", servings: [tuesdayServing], portion: { start: 1, end: 2 } } },
      { recipeId, text: competitor, checked: false, planned: { ingredient: competitor, servings: [tuesdayServing] } },
    ];
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(after).toEqual([
      expect.objectContaining({ id: retained, text: "1 cup GREEN ONIONS?", checked: true,
        planned: { ingredient: prior, servings: [thursdayServing], portion: { start: 0, end: 1 } } }),
      expect.objectContaining({ id: exact, text: competitor, checked: true }),
      expect.objectContaining({ text: live, checked: true, planned: { ingredient: live, servings: [tuesdayServing] } }),
    ]);
    await alice.mutation(api.shoppingItems.addBack, { items });
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });

  it("projects an upper checked cup to the top of reduced demand on both Undo calls", async () => {
    const { alice, edit, generate, list, seed } = await plannedFixture(["4 cups rice"]);
    await seed("4 cups rice", true, 3, 4);
    const items = await alice.mutation(api.shoppingItems.clear, {});
    expect(items[0].planned?.portion).toEqual({ start: 3, end: 4 });
    await edit("2 cups rice");
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(portions(after)).toEqual([[false, 0, 1], [true, 1, 2]]);
    expect(after.map((r) => r.text)).toEqual(["1 cup rice", "1 cup rice"]);
    await alice.mutation(api.shoppingItems.addBack, { items });
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });

  it("keeps an intervening purchase when undoing either half of a serving", async () => {
    const { alice, generate, list, seed, toggle } = await plannedFixture(["2 cups rice"]);
    await seed("2 cups rice", true, 0, 1);
    const open = await seed("2 cups rice", false, 1, 2);
    const items = await alice.mutation(api.shoppingItems.clearChecked, {});
    await toggle(open);
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(after).toEqual([expect.objectContaining({ id: open, text: "2 cups rice", checked: true })]);
    await alice.mutation(api.shoppingItems.addBack, { items });
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });

  it("restores only a surviving date and converts its purchase to the live unit", async () => {
    const { alice, edit, generate, list, toggle } = await plannedFixture(["8 oz rice"], week);
    await generate(week);
    const [row] = await list();
    await toggle(row.id);
    const items = await alice.mutation(api.shoppingItems.clear, {});
    await alice.mutation(api.mealPlans.clearDates, { dates: [tue] });
    await edit("1 lb rice");
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(portions(after)).toEqual([]);
    expect(portions(after, thursdayServing)).toEqual([[true, 0, 0.5], [false, 0.5, 1]]);
    await generate(week);
    expect(await list()).toEqual(after);
  });

  it("validates every row before skipping deleted recipes and snaps accepted endpoint noise", async () => {
    const { alice, generate, list, recipeId } = await plannedFixture(["2 cups rice"]);
    const deleted = await alice.mutation(api.recipes.create, recipe);
    await alice.mutation(api.recipes.remove, { id: deleted });
    const sourceId = await alice.mutation(api.shoppingItems.add, { text: "keep me" });
    const before = await list();
    const tolerance = portionTolerance(2);
    const dated = { recipeId, text: "1 cup rice", checked: true,
      planned: { ingredient: "2 cups rice", servings: [tuesdayServing], portion: { start: 1, end: 2 + tolerance } } };
    const manual = { text: "valid manual", checked: false };
    for (const invalid of [
      { ...dated, recipeId: deleted, planned: { ...dated.planned, servings: [] } },
      { ...dated, recipeId: deleted, text: "x".repeat(501) },
      { ...dated, recipeId: deleted, planned: { ...dated.planned, ingredient: " " } },
      { ...dated, planned: { ...dated.planned, servings: [tuesdayServing, "bad"] } },
      { ...dated, planned: { ...dated.planned, portion: { start: 1, end: 2 + 2 * tolerance } } },
      { ...dated, planned: { ...dated.planned, portion: { start: -2 * tolerance, end: 1 } } },
      { ...dated, planned: { ...dated.planned, portion: { start: 1, end: Infinity } } },
      { ...dated, planned: { ...dated.planned, portion: { start: 1, end: 1 } } },
      { ...dated, planned: { ...dated.planned, ingredient: "1-2 cups rice" } },
      { ...dated, planned: { ...dated.planned, ingredient: "rice" } },
      { ...dated, undoSourceId: sourceId },
    ]) {
      await expect(alice.mutation(api.shoppingItems.addBack, { items: [manual, invalid] })).rejects.toThrow();
      expect(await list()).toEqual(before);
    }
    await alice.mutation(api.shoppingItems.addBack, { items: [dated, { ...dated, recipeId: deleted }, manual] });
    const after = await list();
    expect(after).toHaveLength(4);
    expect(portions(after)).toEqual([[false, 0, 1], [true, 1, 2]]);
    expect(after.find((r) => r.checked)?.planned?.portion?.end).toBe(2);
    await alice.mutation(api.shoppingItems.addBack, { items: [dated, { ...dated, recipeId: deleted }, manual] });
    expect(await list()).toEqual(after);
    await generate();
    expect(await list()).toEqual(after);
  });
});

describe("mixed-version Generate and undated Undo", () => {
  it("suppresses every legacy variant after day generation while preserving legacy-only lines", async () => {
    const { alice, generate, list, recipeId } = await plannedFixture(recipe.ingredients, week);
    const other = await alice.mutation(api.recipes.create, { ...recipe, title: "Milk", ingredients: ["Milk"] });
    await alice.mutation(api.mealPlans.assign, { recipeId: other, date: thu, mealType: dinner, isLeftover: false });
    await generate();
    const before = await list();
    const payload = { items: [
      { recipeId, text: "1 cup rice", checked: true },
      { recipeId, text: "4 cups RICE.", checked: false },
      { recipeId, text: "400 g rice!", checked: true },
      { recipeId: other, text: "Milk", checked: false },
    ] };
    await alice.mutation(api.shoppingItems.restore, payload);
    const afterOld = await list();
    expect(afterOld).toEqual([...before, expect.objectContaining({ recipeId: other, text: "Milk", checked: false })]);
    await generate(week);
    const afterWeek = await list();
    expect(afterWeek).toEqual(expect.arrayContaining([
      afterOld[1], expect.objectContaining({ id: before[0].id, text: "2 cups rice", checked: false }),
      expect.objectContaining({ recipeId: other, text: "Milk", planned: { ingredient: "Milk", servings: [thursdayServing] } }),
    ]));
    expect(afterWeek).toHaveLength(3);
    await alice.mutation(api.shoppingItems.restore, payload);
    expect(await list()).toEqual(afterWeek);
  });

  it("keeps checked and open week portions through an old restore and isolates recipe and manual lines", async () => {
    const { alice, edit, generate, list, recipeId, toggle } = await plannedFixture(recipe.ingredients, week);
    const other = await alice.mutation(api.recipes.create, recipe);
    await generate(week);
    const [whole] = await list();
    await toggle(whole.id);
    await edit("2 cups rice");
    await generate(week);
    const before = await list();
    await alice.mutation(api.shoppingItems.addIngredients, { recipeId, ingredients: ["1 cup rice"] });
    const [direct] = (await list()).filter((row) => !row.planned);
    await alice.mutation(api.shoppingItems.restore, { items: [
      { recipeId, text: "1 cup rice", checked: true },
      { recipeId, text: "2 cups Rice.", checked: false },
      { recipeId: other, text: "1 cup rice", checked: true },
      { text: "1 cup rice", checked: false },
    ] });
    const mixed = await list();
    expect(mixed).toEqual([...before, direct,
      expect.objectContaining({ recipeId: other, text: "1 cup rice", checked: true }),
      expect.objectContaining({ text: "1 cup rice", checked: false }),
    ]);
    expect(mixed.at(-1)?.recipeId).toBeUndefined();
    await generate();
    expect(await list()).toEqual(mixed);
    expect(portions(mixed)).toEqual([[true, 0, 1], [false, 1, 2]]);
    expect(portions(mixed, thursdayServing)).toEqual([[true, 0, 1], [false, 1, 2]]);
  });

  it("preserves the original undated occurrence IDs when old restore precedes dated generation", async () => {
    const { alice, generate, list, recipeId } = await plannedFixture(recipe.ingredients, week);
    const day = { items: [
      { recipeId, text: " 1 cup rice ", checked: true },
      { recipeId, text: "1 cup rice", checked: false },
    ] };
    await alice.mutation(api.shoppingItems.restore, day);
    const original = await list();
    await alice.mutation(api.shoppingItems.restore, day);
    expect(await list()).toEqual(original);
    expect(original.map((row) => row.checked)).toEqual([true, false]);
    await generate();
    const afterDay = await list();
    const legacyWeek = { items: [...day.items, { recipeId, text: "2 cups rice", checked: false }] };
    await alice.mutation(api.shoppingItems.restore, legacyWeek);
    await alice.mutation(api.shoppingItems.restore, legacyWeek);
    expect(await list()).toEqual(afterDay);
    expect(afterDay.filter((row) => !row.planned)).toEqual(original);
    expect(afterDay).toHaveLength(3);
  });

  it("suppresses only the matching dated package literal across repeated opaque servings", async () => {
    const can = "1 (14 oz) can tomatoes";
    const large = "1 (28 oz) can tomatoes";
    const { alice, generate, list, recipeId } = await plannedFixture([can, can], week);
    await generate(week);
    const before = await list();
    expect(before).toHaveLength(4);
    const payload = { items: [
      { recipeId, text: can, checked: false },
      { recipeId, text: can, checked: true },
      { recipeId, text: large, checked: false },
      { text: can, checked: true },
      { text: large, checked: false },
    ] };
    await alice.mutation(api.shoppingItems.restore, payload);
    const after = await list();
    expect(after).toEqual([...before,
      expect.objectContaining({ text: large, checked: false, recipeId }),
      expect.objectContaining({ text: can, checked: true }),
      expect.objectContaining({ text: large, checked: false }),
    ]);
    expect(after.slice(-2).map((row) => row.recipeId)).toEqual([undefined, undefined]);
    await alice.mutation(api.shoppingItems.restore, payload);
    expect(await list()).toEqual(after);
  });

  it("counts tokenless undo by literal, recipe and state even when identical calls overlap", async () => {
    const { alice, generate, list, recipeId } = await plannedFixture();
    const other = await alice.mutation(api.recipes.create, recipe);
    await generate();
    const before = await list();
    const repeated = { recipeId, text: " 1 cup rice ", checked: false };
    const items = [
      repeated,
      { ...repeated, text: "1 cup rice" },
      { ...repeated, checked: true },
      { ...repeated, recipeId: other },
      { ...repeated, recipeId: undefined },
      { ...repeated, text: "1 CUP rice" },
    ];
    const undo = () => alice.mutation(api.shoppingItems.addBack, { items });
    await Promise.all([undo(), undo()]);
    const after = await list();
    expect(after.filter((row) => row.planned)).toEqual(before);
    expect(after.filter((row) => !row.planned).map((row) => [row.recipeId, row.checked, row.text])).toEqual([
      [recipeId, false, "1 cup rice"], [recipeId, false, "1 cup rice"], [recipeId, true, "1 cup rice"],
      [other, false, "1 cup rice"], [undefined, false, "1 cup rice"], [recipeId, false, "1 CUP rice"],
    ]);
    await undo();
    expect(await list()).toEqual(after);
  });

  it("restores equal tokened rows beside an independent addition through edits and future clears", async () => {
    const { alice, list, toggle } = await plannedFixture();
    const text = "milk";
    const first = await alice.mutation(api.shoppingItems.add, { text });
    const second = await alice.mutation(api.shoppingItems.add, { text });
    const items = await alice.mutation(api.shoppingItems.clear, {});
    expect(items.map((item) => item.undoSourceId)).toEqual([first, second]);
    const independent = await alice.mutation(api.shoppingItems.add, { text });
    const undo = () => alice.mutation(api.shoppingItems.addBack, { items: [...items, items[0]] });
    await Promise.all([undo(), undo()]);
    const after = await list();
    expect(after.map((row) => row.text)).toEqual([text, text, text]);
    expect(after[0].id).toBe(independent);
    expect(after.every((row) => !("undoSourceId" in row))).toBe(true);
    const restored = after[1].id as Id<"shoppingItems">;
    await toggle(restored);
    await alice.mutation(api.shoppingItems.updateText, { id: restored, text: "oat milk" });
    const edited = await list();
    await undo();
    expect(await list()).toEqual(edited);
    const checked = await alice.mutation(api.shoppingItems.clearChecked, {});
    expect(checked).toEqual([expect.objectContaining({ text: "oat milk", checked: true, undoSourceId: first })]);
    await alice.mutation(api.shoppingItems.addBack, { items: checked });
    const restoredAgain = await list();
    await undo();
    expect(await list()).toEqual(restoredAgain);
  });

  it("reserves existing and newly tokened sources before satisfying tokenless occurrences", async () => {
    const { alice, list } = await plannedFixture();
    const text = "milk";
    const owned = await alice.mutation(api.shoppingItems.add, { text });
    const removed = await alice.mutation(api.shoppingItems.add, { text });
    const snapshots = await alice.mutation(api.shoppingItems.clear, {});
    await alice.mutation(api.shoppingItems.addBack, { items: [snapshots[0]] });
    const items = [{ text, checked: false }, ...snapshots];
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(after.map((row) => row.text)).toEqual([text, text, text]);
    await alice.mutation(api.shoppingItems.addBack, { items });
    expect(await list()).toEqual(after);
    const next = await alice.mutation(api.shoppingItems.clear, {});
    expect(next.map((row) => row.undoSourceId)).toEqual([owned, removed, after[2].id]);
  });

  it("scopes replay tokens to the owner and ignores existing dated IDs", async () => {
    const { t, alice, generate, list } = await plannedFixture();
    const bob = t.withIdentity(BOB);
    await bob.mutation(api.users.ensure, {});
    const foreign = await bob.mutation(api.shoppingItems.add, { text: "their milk" });
    await generate();
    const before = await list();
    const items = [
      { text: "my milk", checked: true, undoSourceId: foreign },
      { text: "manual rice", checked: false, undoSourceId: before[0].id as Id<"shoppingItems"> },
    ];
    await alice.mutation(api.shoppingItems.addBack, { items });
    const after = await list();
    expect(after).toEqual([...before, expect.objectContaining({ text: "my milk" }), expect.objectContaining({ text: "manual rice" })]);
    await alice.mutation(api.shoppingItems.addBack, { items });
    expect(await list()).toEqual(after);
    expect(await bob.query(api.shoppingItems.list, {})).toEqual([expect.objectContaining({ id: foreign, text: "their milk" })]);
  });
});
