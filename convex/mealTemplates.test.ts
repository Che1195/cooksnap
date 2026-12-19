import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { ALICE, BOB, makeTest } from "./test.setup";

it("rejects empty and whitespace-only template names", async () => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.users.ensure, {});
  const days = { "0": { breakfast: [], lunch: [], dinner: [], snack: [] } };
  for (const name of ["", "   "]) {
    await expect(alice.mutation(api.mealTemplates.save, { name, days })).rejects.toThrow("Template name is required");
  }
  expect(await alice.query(api.mealTemplates.list, {})).toEqual([]);
});

it("rejects deleted, foreign, and malformed recipe references in saved templates", async () => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  const bob = t.withIdentity(BOB);
  await alice.mutation(api.users.ensure, {});
  await bob.mutation(api.users.ensure, {});
  const source = { title: "Rice", ingredients: ["rice"], instructions: ["Cook"], sourceUrl: "", tags: [] };
  const deleted = await alice.mutation(api.recipes.create, source);
  const foreign = await bob.mutation(api.recipes.create, source);
  await alice.mutation(api.recipes.remove, { id: deleted });
  for (const recipeId of [deleted, foreign, "bad-id"]) {
    await expect(alice.mutation(api.mealTemplates.save, { name: "Week", days: { "0": {
      breakfast: [], lunch: [], snack: [], dinner: [{ recipeId, isLeftover: false, position: 0 }],
    } } })).rejects.toThrow();
  }
  expect(await alice.query(api.mealTemplates.list, {})).toEqual([]);
});

it("rejects invalid weekday keys, negative/fractional positions, oversized names, and invalid apply dates (CS-18)", async () => {
  const t = makeTest();
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.users.ensure, {});
  const empty = { breakfast: [], lunch: [], dinner: [], snack: [] };
  const r1 = await alice.mutation(api.recipes.create, {
    title: "Rice", ingredients: ["rice"], instructions: ["Cook"], sourceUrl: "", tags: [],
  });

  await expect(
    alice.mutation(api.mealTemplates.save, { name: "x".repeat(121), days: { "0": empty } }),
  ).rejects.toThrow("Template name must be at most 120 characters");

  await expect(
    alice.mutation(api.mealTemplates.save, { name: "Bad key", days: { monday: empty } }),
  ).rejects.toThrow("Template day keys must be 0 through 6");

  await expect(
    alice.mutation(api.mealTemplates.save, {
      name: "Bad pos",
      days: { "0": { ...empty, dinner: [{ recipeId: r1, isLeftover: false, position: -1.5 }] } },
    }),
  ).rejects.toThrow("Invalid meal position");

  const validId = await alice.mutation(api.mealTemplates.save, {
    name: "Valid",
    days: { "0": { ...empty, dinner: [{ recipeId: r1, isLeftover: false, position: 0 }] } },
  });
  await expect(
    alice.mutation(api.mealTemplates.apply, { templateId: validId, weekDates: ["not-a-date"] }),
  ).rejects.toThrow("Date must be a valid YYYY-MM-DD date");
});
