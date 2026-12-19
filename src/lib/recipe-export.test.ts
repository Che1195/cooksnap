import { describe, it, expect } from "vitest";
import {
  serializeRecipeExport,
  parseRecipeExport,
  formatImportSummary,
  EXPORT_VERSION,
} from "./recipe-export";
import type { Recipe } from "@/types";
import { recipeFingerprint, type RecipeInterpretation } from "./recipe-interpretation";

const recipe = (overrides: Partial<Recipe> = {}): Recipe => ({
  id: "r1",
  title: "Test Pasta",
  image: "https://example.com/img.jpg",
  ingredients: ["8 oz spaghetti", "1 cup tomato sauce"],
  instructions: ["Boil pasta.", "Add sauce."],
  sourceUrl: "https://example.com/pasta",
  tags: ["dinner", "italian"],
  createdAt: "2026-07-01T00:00:00Z",
  prepTime: "PT10M",
  cookTime: "PT20M",
  totalTime: "PT30M",
  servings: "4",
  author: "Chef",
  cuisineType: "Italian",
  difficulty: "Easy",
  rating: 5,
  isFavorite: true,
  notes: "Family favorite",
  ...overrides,
});

describe("serializeRecipeExport", () => {
  it("produces a versioned envelope with all recipes and marks images as links", () => {
    const json = serializeRecipeExport([recipe()]);
    const parsed = JSON.parse(json);

    expect(parsed.app).toBe("cooksnap");
    expect(parsed.version).toBe(EXPORT_VERSION);
    expect(parsed.imageMode).toBe("links");
    expect(typeof parsed.exportedAt).toBe("string");
    expect(parsed.recipes).toHaveLength(1);
    expect(parsed.recipes[0].title).toBe("Test Pasta");
  });
});

describe("formatImportSummary", () => {
  it("formats clean imports with optional duplicate count", () => {
    expect(formatImportSummary({ added: 1, skipped: 0, unrecoverableImages: [] })).toBe(
      "Imported 1 recipe",
    );
    expect(formatImportSummary({ added: 2, skipped: 1, unrecoverableImages: [] })).toBe(
      "Imported 2 recipes, skipped 1 duplicate",
    );
  });

  it("explicitly reports unrecoverable images and truncates long lists", () => {
    expect(
      formatImportSummary({
        added: 1,
        skipped: 0,
        unrecoverableImages: ["Test Pasta"],
      }),
    ).toBe("Imported 1 recipe. 1 image could not be recovered (Test Pasta).");

    expect(
      formatImportSummary({
        added: 5,
        skipped: 0,
        unrecoverableImages: ["A", "B", "C", "D", "E"],
      }),
    ).toBe("Imported 5 recipes. 5 images could not be recovered (A, B, C and 2 more).");
  });
});

describe("parseRecipeExport", () => {
  it("still accepts version-1 backups", () => {
    const imported = parseRecipeExport(JSON.stringify({ app: "cooksnap", version: 1, recipes: [recipe()] }));
    expect(imported[0].ingredients).toEqual(recipe().ingredients);
  });

  it("round-trips validated interpretation and discards stale optional annotations", () => {
    const original = recipe({ ingredients: ["2 eggs"], instructions: ["Beat eggs."] });
    const interpretation: RecipeInterpretation = {
      version: 1, sourceFingerprint: recipeFingerprint(original),
      ingredients: [{ id: "eggs", index: 0, name: "eggs", aliases: [], quantities: [{ start: 0, end: 1, text: "2", role: "amount", value: 2 }] }],
      instructions: [],
    };
    original.interpretation = interpretation;
    expect(parseRecipeExport(serializeRecipeExport([original]))[0].interpretation).toEqual(interpretation);
    const stale = { ...original, ingredients: ["3 eggs"] };
    const restored = parseRecipeExport(serializeRecipeExport([stale]))[0];
    expect(restored.interpretation).toBeUndefined();
    expect(restored.ingredients).toEqual(["3 eggs"]);
  });

  it("round-trips all recipe fields", () => {
    const original = recipe();
    const imported = parseRecipeExport(serializeRecipeExport([original]));

    expect(imported).toHaveLength(1);
    const r = imported[0];
    expect(r.title).toBe(original.title);
    expect(r.image).toBe(original.image);
    expect(r.ingredients).toEqual(original.ingredients);
    expect(r.instructions).toEqual(original.instructions);
    expect(r.sourceUrl).toBe(original.sourceUrl);
    expect(r.tags).toEqual(original.tags);
    expect(r.prepTime).toBe(original.prepTime);
    expect(r.servings).toBe(original.servings);
    expect(r.difficulty).toBe("Easy");
    expect(r.rating).toBe(5);
    expect(r.isFavorite).toBe(true);
    expect(r.notes).toBe(original.notes);
  });

  it("rejects invalid JSON", () => {
    expect(() => parseRecipeExport("not json{{{")).toThrow(/valid/i);
  });

  it("rejects JSON without the cooksnap envelope", () => {
    expect(() => parseRecipeExport(JSON.stringify({ recipes: [] }))).toThrow(
      /cooksnap export/i
    );
  });

  it("rejects unsupported versions", () => {
    const json = JSON.stringify({ app: "cooksnap", version: 999, recipes: [] });
    expect(() => parseRecipeExport(json)).toThrow(/version/i);
  });

  it("skips entries without a valid title or ingredient/instruction arrays", () => {
    const json = JSON.stringify({
      app: "cooksnap",
      version: EXPORT_VERSION,
      exportedAt: "2026-07-07T00:00:00Z",
      recipes: [
        { title: "", ingredients: [], instructions: [] },
        { title: "Valid", ingredients: ["1 egg"], instructions: ["Fry."] },
        { title: "Bad shape", ingredients: "nope", instructions: [] },
      ],
    });

    const imported = parseRecipeExport(json);
    expect(imported).toHaveLength(1);
    expect(imported[0].title).toBe("Valid");
  });

  it("fills defaults and sanitizes invalid optional fields", () => {
    const json = JSON.stringify({
      app: "cooksnap",
      version: EXPORT_VERSION,
      recipes: [
        {
          title: "Sparse",
          ingredients: ["1 egg"],
          instructions: ["Fry."],
          rating: 42,
          difficulty: "Impossible",
          isFavorite: "yes",
          ingredientsExtra: "ignored",
        },
      ],
    });

    const [r] = parseRecipeExport(json);
    expect(r.sourceUrl).toBe("");
    expect(r.tags).toEqual([]);
    expect(r.image).toBeNull();
    expect(r.rating).toBeNull();
    expect(r.difficulty).toBeNull();
    expect(r.isFavorite).toBe(false);
    expect(r.notes).toBeNull();
  });

  it("filters non-string entries out of ingredient/instruction arrays", () => {
    const json = JSON.stringify({
      app: "cooksnap",
      version: EXPORT_VERSION,
      recipes: [
        {
          title: "Mixed",
          ingredients: ["1 egg", 42, null, "salt"],
          instructions: ["Fry.", {}],
        },
      ],
    });

    const [r] = parseRecipeExport(json);
    expect(r.ingredients).toEqual(["1 egg", "salt"]);
    expect(r.instructions).toEqual(["Fry."]);
  });
});
