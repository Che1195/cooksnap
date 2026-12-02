import { describe, expect, it } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { plannedText, reconcilePlan, reconcileUndo, type PlanChanges } from "./plannedShopping";

type Row = Doc<"shoppingItems">;
const recipeId = "rice" as Id<"recipes">;
const userId = "owner" as Id<"users">;
const tue = "2026-12-01";
const thu = "2026-12-03";
const first = tue + "/dinner/0";
const second = thu + "/dinner/0";
const dates = new Set([tue, thu]);

function row(id: number, ingredient: string, checked: boolean, interval?: [number, number], servings = [first]): Row {
  const planned = { ingredient, servings, ...(interval && { portion: { start: interval[0], end: interval[1] } }) };
  return { _id: `row-${id}` as Row["_id"], _creationTime: id, userId, recipeId, checked, planned, text: plannedText(planned) };
}

function live(text: string, serving = first) {
  return { recipeId, text, serving };
}

function apply(rows: Row[], changes: PlanChanges): Row[] {
  const nextId = Math.max(0, ...rows.map((item) => item._creationTime)) + 1;
  return [
    ...rows.filter((r) => !changes.remove.includes(r._id)).map((r) => {
      const update = changes.update.find(({ id }) => r._id === id);
      return update ? { ...r, text: update.text, planned: update.planned } : r;
    }),
    ...changes.insert.map((item, index) => ({
      ...item, _id: `row-${nextId + index}` as Row["_id"], _creationTime: nextId + index, userId,
    })),
  ];
}

function coverage(rows: Row[], serving = first) {
  return rows.filter((r) => r.planned?.servings.includes(serving))
    .map((r) => [r.checked, r.planned?.portion?.start, r.planned?.portion?.end, r.text])
    .sort((a, b) => Number(a[1] ?? 0) - Number(b[1] ?? 0));
}

const noChanges = { remove: [], update: [], insert: [] };

describe("planned shopping", () => {
  it("matches normalized names and compatible units while preserving checked IDs and live spelling", () => {
    const before = [row(1, "8 oz Green-Onions.", true), row(2, "100 g Green-Onions.", true)];
    const wanted = [live("1 lb green onion, diced"), live("100 g green onion")];
    const after = apply(before, reconcilePlan(before, dates, wanted));
    expect(after.map(({ _id, text, checked, planned }) => [_id, text, checked, planned?.portion])).toEqual([
      [before[0]._id, "1/2 lb green onion, diced", true, { start: 0, end: 0.5 }],
      [before[1]._id, "100 g green onion", true, undefined],
      ["row-3", "1/2 lb green onion, diced", false, { start: 0.5, end: 1 }],
    ]);
    expect(reconcilePlan(after, dates, wanted)).toEqual(noChanges);
  });

  it("leaves ambiguous normalized candidates unmatched after binding exact lines", () => {
    const before = [row(1, "1 cup rice", true), row(2, "1 cup Rice.", true), row(3, "100 g rice", true)];
    const wanted = [live("3 cups RICE"), live("2 cups rice."), live("100 g rice")];
    const after = apply(before, reconcilePlan(before, dates, wanted));
    expect(after.map(({ _id, text, checked }) => [_id, text, checked])).toEqual([
      [before[2]._id, "100 g rice", true], ["row-4", "2 cups rice.", false], ["row-5", "3 cups RICE", false],
    ]);
    expect(reconcilePlan(after, dates, wanted)).toEqual(noChanges);
  });

  it("splits an overlapping open row around a checked interior and reuses the open prefix ID", () => {
    const before = [row(1, "2 cups rice", false), row(2, "2 cups rice", true, [1, 2])];
    const wanted = [live("3 cups rice")];
    const after = apply(before, reconcilePlan(before, dates, wanted));
    expect(coverage(after)).toEqual([
      [false, 0, 1, "1 cup rice"], [true, 1, 2, "1 cup rice"], [false, 2, 3, "1 cup rice"],
    ]);
    expect(after.map(({ _id }) => _id)).toEqual(["row-1", "row-2", "row-3"]);
    expect(reconcilePlan(after, dates, wanted)).toEqual(noChanges);
  });

  it("reserves a matching suffix ID even when the prefix is visited first", () => {
    const before = [row(1, "3 cups rice", false, [2, 3]), row(2, "3 cups rice", true, [1, 2])];
    const wanted = [live("3 cups rice")];
    const after = apply(before, reconcilePlan(before, dates, wanted));
    expect(after.map(({ _id, planned }) => [_id, planned?.portion])).toEqual([
      ["row-1", { start: 2, end: 3 }], ["row-2", { start: 1, end: 2 }], ["row-3", { start: 0, end: 1 }],
    ]);
    expect(reconcilePlan(after, dates, wanted)).toEqual(noChanges);
  });

  it("combines both checked halves, clips extra credit and opens any later increase", () => {
    let rows = [row(1, "2 cups rice", true, [0, 1]), row(2, "2 cups rice", true, [1, 2])];
    rows = apply(rows, reconcilePlan(rows, dates, [live("2 cups rice")]));
    expect(coverage(rows)).toEqual([[true, undefined, undefined, "2 cups rice"]]);
    rows = apply(rows, reconcilePlan(rows, dates, [live("3/4 cup rice")]));
    expect(coverage(rows)).toEqual([[true, undefined, undefined, "3/4 cup rice"]]);
    rows = apply(rows, reconcilePlan(rows, dates, [live("2 cups rice")]));
    expect(coverage(rows)).toEqual([[true, 0, 0.75, "3/4 cup rice"], [false, 0.75, 2, "1 1/4 cups rice"]]);
  });

  it("keeps the original ID and demand with out-of-scope servings", () => {
    const before = [row(1, "1 cup rice", true, undefined, [first, second])];
    const wanted = [live("2 cups rice"), live("2 cups rice", second)];
    const partial = apply(before, reconcilePlan(before, new Set([tue]), wanted));
    expect(partial[0]).toEqual(row(1, "1 cup rice", true, undefined, [second]));
    expect(coverage(partial)).toEqual([[true, 0, 1, "1 cup rice"], [false, 1, 2, "1 cup rice"]]);
    const week = apply(partial, reconcilePlan(partial, dates, wanted));
    expect(coverage(week, second)).toEqual(coverage(week));
    expect(week.filter((r) => r.checked).map((r) => r._id)).toEqual(["row-1", "row-2"]);
    expect(reconcilePlan(week, dates, wanted)).toEqual(noChanges);
    const removed = apply(week, reconcilePlan(week, new Set([tue]), []));
    expect(coverage(removed)).toEqual([]);
    expect(coverage(removed, second)).toEqual([[true, 0, 1, "1 cup rice"], [false, 1, 2, "1 cup rice"]]);
  });

  it("retains exact opaque occurrences independently and drops changed opaque lines", () => {
    const can = "1 (14 oz) can tomatoes";
    const occurrence = tue + "/dinner/1";
    const before = [row(1, can, true), row(2, can, false, undefined, [occurrence])];
    expect(reconcilePlan(before, dates, [live(can), live(can, occurrence)])).toEqual(noChanges);
    const after = apply(before, reconcilePlan(before, dates, [live("1 (28 oz) can tomatoes"), live(can, occurrence)]));
    expect(after.map(({ _id, checked, text }) => [_id, checked, text])).toEqual([
      ["row-2", false, can], ["row-3", false, "1 (28 oz) can tomatoes"],
    ]);
  });

  it("retains a positive tiny delta beyond endpoint tolerance with a decimal amount", () => {
    const before = [row(1, "1 cup rice", true)];
    const wanted = [live("1.000000001 cups rice")];
    const after = apply(before, reconcilePlan(before, dates, wanted));
    expect(after[1].text).toMatch(/^0\.0+\d+ cup rice$/);
    expect(after[1].planned?.portion).toEqual({ start: 1, end: 1.000000001 });
    expect(reconcilePlan(after, dates, wanted)).toEqual(noChanges);
  });

  it("projects a displaced snapshot at the top of demand on every Undo", () => {
    const snapshots = [{ recipeId, text: "1 cup rice", checked: true, planned: row(1, "4 cups rice", true, [3, 4]).planned! }];
    const wanted = [live("2 cups rice")];
    const after = apply([], reconcileUndo([], wanted, snapshots));
    expect(coverage(after)).toEqual([[false, 0, 1, "1 cup rice"], [true, 1, 2, "1 cup rice"]]);
    expect(reconcileUndo(after, wanted, snapshots)).toEqual(noChanges);
    expect(reconcilePlan(after, dates, wanted)).toEqual(noChanges);
  });
});
