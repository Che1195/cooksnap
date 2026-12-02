import { describe, expect, it } from "vitest";
import { makeTest } from "./test.setup";

describe("schema", () => {
  it("round-trips legacy shopping rows and optional portion and Undo metadata", async () => {
    const t = makeTest();
    const { rows, expected } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "u1", email: "a@b.c" });
      const recipeId = await ctx.db.insert("recipes", {
        userId,
        title: "Toast",
        sourceUrl: "",
        isFavorite: false,
        ingredients: ["bread"],
        instructions: ["toast it"],
        tags: [],
      });
      const manual = { userId, text: "bread", checked: false };
      const manualId = await ctx.db.insert("shoppingItems", manual);
      const undated = { ...manual, recipeId };
      const planned = {
        ingredient: "2 slices bread",
        servings: ["2026-12-01/dinner/0"],
      };
      const full = { ...undated, text: planned.ingredient, planned };
      const checkedPortion = {
        ...full,
        text: "1 slice bread",
        checked: true,
        planned: { ...planned, portion: { start: 0, end: 1 } },
      };
      const openPortion = {
        ...checkedPortion,
        checked: false,
        planned: { ...planned, portion: { start: 1, end: 2 } },
      };
      const restored = { ...manual, undoSourceId: manualId };
      const expected = [manual, undated, full, checkedPortion, openPortion, restored];
      const ids = [manualId];
      for (const row of expected.slice(1)) {
        ids.push(await ctx.db.insert("shoppingItems", row));
      }

      return { rows: await Promise.all(ids.map((id) => ctx.db.get(id))), expected };
    });

    expect(rows).toStrictEqual(
      expected.map((row) => ({
        ...row,
        _id: expect.any(String),
        _creationTime: expect.any(Number),
      })),
    );
  });
});
