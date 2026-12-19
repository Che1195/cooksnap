// ---------------------------------------------------------------------------
// Tests for ingredient-aggregator — merging duplicate shopping list items
// ---------------------------------------------------------------------------

import { describe, it, expect } from "vitest";
import {
  normalizeIngredientName,
  normalizeUnit,
  canConvertUnits,
  convertQuantity,
  aggregateIngredients,
  formatMergedLine,
} from "./ingredient-aggregator";
import { parseIngredient } from "./ingredient-parser";

// ---------------------------------------------------------------------------
// normalizeIngredientName
// ---------------------------------------------------------------------------

describe("normalizeIngredientName", () => {
  it("lowercases and trims", () => {
    expect(normalizeIngredientName("  Garlic  ")).toBe("garlic");
  });

  it("collapses whitespace", () => {
    expect(normalizeIngredientName("red  bell   pepper")).toBe(
      "red bell pepper",
    );
  });

  it("strips trailing s for basic plurals", () => {
    expect(normalizeIngredientName("onions")).toBe("onion");
    expect(normalizeIngredientName("carrots")).toBe("carrot");
  });

  it("handles -oes plurals (tomatoes → tomato)", () => {
    expect(normalizeIngredientName("tomatoes")).toBe("tomato");
    expect(normalizeIngredientName("potatoes")).toBe("potato");
  });

  it("handles -ies plurals (berries → berry)", () => {
    expect(normalizeIngredientName("berries")).toBe("berry");
    expect(normalizeIngredientName("anchovies")).toBe("anchovy");
  });

  it("handles -ves plurals (leaves → leaf)", () => {
    expect(normalizeIngredientName("leaves")).toBe("leaf");
  });

  it("does not depluralize short words", () => {
    expect(normalizeIngredientName("gas")).toBe("gas");
  });

  it("does not depluralize exception words", () => {
    expect(normalizeIngredientName("hummus")).toBe("hummus");
    expect(normalizeIngredientName("couscous")).toBe("couscous");
    expect(normalizeIngredientName("asparagus")).toBe("asparagus");
  });
});

// ---------------------------------------------------------------------------
// normalizeUnit
// ---------------------------------------------------------------------------

describe("normalizeUnit", () => {
  it("returns null for null input", () => {
    expect(normalizeUnit(null)).toBeNull();
  });

  it("maps plural to canonical", () => {
    expect(normalizeUnit("cups")).toBe("cup");
    expect(normalizeUnit("tablespoons")).toBe("tbsp");
    expect(normalizeUnit("teaspoons")).toBe("tsp");
    expect(normalizeUnit("ounces")).toBe("oz");
    expect(normalizeUnit("pounds")).toBe("lb");
    expect(normalizeUnit("lbs")).toBe("lb");
  });

  it("handles case insensitivity", () => {
    expect(normalizeUnit("Cups")).toBe("cup");
    expect(normalizeUnit("TBSP")).toBe("tbsp");
  });

  it("passes through unknown units lowercased", () => {
    expect(normalizeUnit("quart")).toBe("quart");
  });
});

// ---------------------------------------------------------------------------
// canConvertUnits / convertQuantity
// ---------------------------------------------------------------------------

describe("canConvertUnits", () => {
  it("returns true for same-family volume units", () => {
    expect(canConvertUnits("tsp", "tbsp")).toBe(true);
    expect(canConvertUnits("tbsp", "cup")).toBe(true);
    expect(canConvertUnits("tsp", "cup")).toBe(true);
  });

  it("returns true for same-family weight units", () => {
    expect(canConvertUnits("oz", "lb")).toBe(true);
    expect(canConvertUnits("g", "kg")).toBe(true);
  });

  it("returns false for cross-family units", () => {
    expect(canConvertUnits("cup", "oz")).toBe(false);
    expect(canConvertUnits("tsp", "g")).toBe(false);
    expect(canConvertUnits("lb", "kg")).toBe(false);
  });

  it("returns false for unknown units", () => {
    expect(canConvertUnits("clove", "bunch")).toBe(false);
  });
});

describe("convertQuantity", () => {
  it("converts tsp to tbsp", () => {
    expect(convertQuantity(3, "tsp", "tbsp")).toBeCloseTo(1);
  });

  it("converts tbsp to cup", () => {
    expect(convertQuantity(16, "tbsp", "cup")).toBeCloseTo(1);
  });

  it("converts oz to lb", () => {
    expect(convertQuantity(16, "oz", "lb")).toBeCloseTo(1);
  });

  it("converts g to kg", () => {
    expect(convertQuantity(1000, "g", "kg")).toBeCloseTo(1);
  });
});

// ---------------------------------------------------------------------------
// aggregateIngredients
// ---------------------------------------------------------------------------

describe("aggregateIngredients", () => {
  it("returns empty array for empty input", () => {
    expect(aggregateIngredients([])).toEqual([]);
  });

  it("passes through single items unchanged", () => {
    const result = aggregateIngredients(["1 cup rice"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 cup rice");
  });

  it("sums same ingredient with same unit", () => {
    const result = aggregateIngredients(["1 cup rice", "2 cups rice"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("3 cups rice");
  });

  it("sums with fractional quantities", () => {
    const result = aggregateIngredients(["1/2 cup flour", "1/4 cup flour"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("3/4 cup flour");
  });

  it("converts compatible volume units (tbsp → cup)", () => {
    // 1 cup + 8 tbsp = 1 cup + 0.5 cup = 1.5 cups
    const result = aggregateIngredients([
      "1 cup olive oil",
      "8 tbsp olive oil",
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/2 cups olive oil");
  });

  it("converts tsp to tbsp when merging", () => {
    // 1 tbsp + 3 tsp = 1 tbsp + 1 tbsp = 2 tbsp
    const result = aggregateIngredients(["1 tbsp salt", "3 tsp salt"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("2 tbsp salt");
  });

  it("keeps unitless items with quantities", () => {
    const result = aggregateIngredients(["1 onion", "2 onions"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("3 onion");
  });

  it("deduplicates unquantified items", () => {
    const result = aggregateIngredients(["salt to taste", "salt to taste"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("salt to taste");
  });

  it("keeps unquantified separate from quantified", () => {
    const result = aggregateIngredients(["salt to taste", "1 tsp salt"]);
    expect(result).toHaveLength(2);
    expect(result).toContain("salt to taste");
    expect(result).toContain("1 tsp salt");
  });

  it("strips section headers", () => {
    const result = aggregateIngredients([
      "## For the sauce:",
      "1 cup tomato sauce",
      "## For the pasta:",
      "1 cup tomato sauce",
    ]);
    expect(result).not.toContain("## For the sauce:");
    expect(result).not.toContain("## For the pasta:");
    // Tomato sauce should be aggregated without headers
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("2 cups tomato sauce");
  });

  it("merges prep notes from different entries", () => {
    const result = aggregateIngredients(["1 onion, diced", "1 onion, sliced"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("2 onion, diced / sliced");
  });

  it("deduplicates identical prep notes", () => {
    const result = aggregateIngredients(["1 onion, diced", "1 onion, diced"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("2 onion, diced");
  });

  it("handles plural name normalization (onions + onion)", () => {
    const result = aggregateIngredients(["1 onion", "2 onions"]);
    expect(result).toHaveLength(1);
    // Should use the first-seen display name
    expect(result[0]).toBe("3 onion");
  });

  it("handles multiple different ingredients correctly", () => {
    const result = aggregateIngredients([
      "1 cup rice",
      "2 tbsp olive oil",
      "2 cups rice",
      "1 tbsp olive oil",
    ]);
    expect(result).toHaveLength(2);
    const rice = result.find((l) => l.includes("rice"));
    const oil = result.find((l) => l.includes("olive oil"));
    expect(rice).toBe("3 cups rice");
    expect(oil).toBe("3 tbsp olive oil");
  });

  it("handles weight unit conversion (oz → lb)", () => {
    // 1 lb + 8 oz = 1 lb + 0.5 lb = 1.5 lb
    const result = aggregateIngredients(["1 lb chicken", "8 oz chicken"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/2 lb chicken");
  });

  it("handles metric weight conversion (g → kg)", () => {
    // 1 kg + 500 g = 1.5 kg
    const result = aggregateIngredients(["1 kg flour", "500 g flour"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/2 kg flour");
  });
});

// ---------------------------------------------------------------------------
// Unit merging must not depend on the order units are encountered.
// Regression tests for a bug where quantities from the second unit group were
// converted as if they were in the first group's unit whenever the smaller
// unit appeared first (e.g. 1 cup counted as 1 tbsp — a 48x undercount).
// ---------------------------------------------------------------------------

describe("unit merging is order-independent", () => {
  it("merges tsp into tbsp when the smaller unit appears first", () => {
    // 3 tsp + 1 tbsp = 2 tbsp
    const result = aggregateIngredients(["3 tsp salt", "1 tbsp salt"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("2 tbsp salt");
  });

  it("merges tbsp into cup when the smaller unit appears first", () => {
    // 8 tbsp + 1 cup = 1.5 cups
    const result = aggregateIngredients([
      "8 tbsp olive oil",
      "1 cup olive oil",
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/2 cups olive oil");
  });

  it("merges oz into lb when ounces appear first", () => {
    // 8 oz + 1 lb = 1.5 lb
    const result = aggregateIngredients(["8 oz chicken", "1 lb chicken"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/2 lb chicken");
  });

  it("merges g into kg when grams appear first", () => {
    // 500 g + 1 kg = 1.5 kg
    const result = aggregateIngredients(["500 g flour", "1 kg flour"]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/2 kg flour");
  });

  it("merges three volume unit groups in smallest-first order", () => {
    // 1 tsp + 1 cup + 5 tbsp = 64 tsp = 1 1/3 cups
    const result = aggregateIngredients([
      "1 tsp oil",
      "1 cup oil",
      "5 tbsp oil",
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe("1 1/3 cups oil");
  });

  it("produces the same total for both encounter orders", () => {
    const smallFirst = aggregateIngredients(["1 tbsp butter", "1 cup butter"]);
    const largeFirst = aggregateIngredients(["1 cup butter", "1 tbsp butter"]);
    expect(smallFirst).toEqual(largeFirst);
  });
});

describe("unit pluralization", () => {
  it("does not pluralize unit abbreviations", () => {
    expect(aggregateIngredients(["4 oz cheese", "4 oz cheese"])[0]).toBe(
      "8 oz cheese",
    );
    expect(aggregateIngredients(["2 tsp vanilla", "2 tsp vanilla"])[0]).toBe(
      "4 tsp vanilla",
    );
    expect(aggregateIngredients(["1 tbsp salt", "3 tsp salt"])[0]).toBe(
      "2 tbsp salt",
    );
  });

  it("still pluralizes word units", () => {
    expect(aggregateIngredients(["1 cup rice", "2 cups rice"])[0]).toBe(
      "3 cups rice",
    );
    expect(aggregateIngredients(["1 clove garlic", "2 cloves garlic"])[0]).toBe(
      "3 cloves garlic",
    );
  });
});

describe("source-preserving shopping amounts", () => {
  it("skips headers and keeps an unquantified line beside quantified buckets", () => {
    expect(
      aggregateIngredients([
        "## Pantry",
        "Rice",
        "rice",
        "1 cup rice",
        "100 g rice",
      ]),
    ).toEqual(["1 cup rice", "100 g rice", "Rice"]);
  });

  it.each([
    "1-2 tbsp butter",
    "2 (14 oz) cans tomatoes",
    "1 cup (120g) flour",
    "1 cup flour, plus more",
    "1 cup + 100 g rice",
    "14-ounce can tomatoes",
  ])("preserves complex row %s exactly", (row) => {
    expect(aggregateIngredients([row])).toEqual([row]);
    expect(aggregateIngredients([row, row])).toEqual([row, row]);
  });
  it("keeps incompatible measures as separate round-trippable rows", () => {
    const rows = aggregateIngredients(["1 cup rice", "100 g rice"]);
    expect(rows).toEqual(["1 cup rice", "100 g rice"]);
    expect(aggregateIngredients(rows)).toEqual(rows);
    expect(aggregateIngredients([...rows, "100 g rice"])).toEqual([
      "1 cup rice",
      "200 g rice",
    ]);
  });
});

describe("formatMergedLine", () => {
  it.each([1e-9, 1e-8, 1e-7, 1.234567890123456e-7, 1.234567890123456e21])(
    "round-trips %s without scientific notation",
    (quantity) => {
      const line = formatMergedLine(quantity, "g", "saffron", null);

      expect(line).not.toMatch(/[eE][+-]?\d/);
      expect(parseIngredient(line)).toMatchObject({
        quantity,
        unit: "g",
        name: "saffron",
        prepNote: null,
      });
    },
  );

  it("preserves readable fractions, name casing and prep notes", () => {
    expect(formatMergedLine(1.5, "cup", "Red Onion", "diced")).toBe(
      "1 1/2 cups Red Onion, diced",
    );
    expect(formatMergedLine(0.5, null, "Red Onion", null)).toBe("1/2 Red Onion");
  });
});

it("does not approximate exact decimal shopping totals", () => {
  expect(aggregateIngredients(["0.1 g saffron", "0.1 g saffron"])).toEqual([
    "1/5 g saffron",
  ]);
});

it.each([
  "100% whole wheat flour",
  "9-inch pastry sheet",
  "14 cm pastry sheet",
  "350°F water",
  "350 F water",
])("never adds descriptive numerals in %s", (line) => {
  expect(aggregateIngredients([line, line])).toEqual([line, line]);
});

describe("singular/plural ingredient merging (CS-20)", () => {
  it("normalizes -ves and -ies words accurately without mangling olives, chives, cloves, or cookies", () => {
    expect(normalizeIngredientName("olives")).toBe("olive");
    expect(normalizeIngredientName("chives")).toBe("chive");
    expect(normalizeIngredientName("cloves")).toBe("clove");
    expect(normalizeIngredientName("cookies")).toBe("cookie");
    expect(normalizeIngredientName("brownies")).toBe("brownie");
    expect(normalizeIngredientName("bay leaves")).toBe("bay leaf");
    expect(normalizeIngredientName("walnut halves")).toBe("walnut half");
    expect(normalizeIngredientName("berries")).toBe("berry");
  });

  it("merges singular and plural olives, chives, cookies, and bay leaves", () => {
    expect(aggregateIngredients(["1 olive", "2 olives"])).toEqual(["3 olive"]);
    expect(aggregateIngredients(["1 tbsp chive", "2 tbsp chives"])).toEqual(["3 tbsp chive"]);
    expect(aggregateIngredients(["1 cookie", "2 cookies"])).toEqual(["3 cookie"]);
    expect(aggregateIngredients(["1 bay leaf", "2 bay leaves"])).toEqual(["3 bay leaf"]);
  });
});
