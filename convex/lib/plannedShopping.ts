import {
  canConvertUnits,
  convertQuantity,
  formatMergedLine,
  isSimpleShoppingIngredient,
  normalizeIngredientName,
  normalizeUnit,
} from "../../src/lib/ingredient-aggregator";
import { parseIngredient } from "../../src/lib/ingredient-parser";
import type { PlannedIngredient } from "../../src/types";
import type { Doc, Id } from "../_generated/dataModel";

type Item = { recipeId: Id<"recipes">; text: string; serving: string };
type Row = Doc<"shoppingItems">;
type Portion = NonNullable<PlannedIngredient["portion"]>;
type Source = { key: string; name: string; quantity: number | null; unit: string | null; prepNote: string | null };
type Membership = { row: Row & { recipeId: Item["recipeId"] }; planned: PlannedIngredient };
type Candidate = {
  ingredient: string;
  source: Source | undefined;
  checked: (Portion | undefined)[];
  members: Membership[];
};
type Target = { ingredient: string; source: Source | undefined };
type Contribution = {
  recipeId: Item["recipeId"];
  serving: string;
  target: Target;
  portion?: Portion;
  checked: boolean;
  members: Membership[];
};
type Bucket = {
  recipeId: Item["recipeId"];
  planned: PlannedIngredient;
  checked: boolean;
};

export type DatedSnapshot = Pick<Row, "text" | "checked"> & {
  recipeId: Item["recipeId"];
  planned: PlannedIngredient;
};

export type PlanChanges = {
  remove: Row["_id"][];
  update: Array<{ id: Row["_id"]; text: string; planned: PlannedIngredient }>;
  insert: Array<Bucket & { text: string }>;
};

export function portionTolerance(demand: number): number {
  return 8 * Number.EPSILON * Math.max(1, Math.abs(demand));
}

function parseSource(ingredient: string): Source | undefined {
  if (!isSimpleShoppingIngredient(ingredient)) return;
  const { name, quantity, unit, prepNote } = parseIngredient(ingredient);
  const key = comparisonName(name);
  if (!key || (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0))) return;
  return { key, name, quantity, unit: normalizeUnit(unit), prepNote };
}

function comparisonName(name: string) {
  return normalizeIngredientName(name.trim().replace(/[.,;:!?]+$/, "")
    .replace(/[‘’]/g, "'").replace(/(\p{L})[-‐‑](?=\p{L})/gu, "$1 "));
}

export function plannedText({ ingredient, servings, portion }: PlannedIngredient): string {
  if (!portion && servings.length === 1) return ingredient;
  const source = parseSource(ingredient);
  if (!source?.quantity) return ingredient;
  const amount = portion ? portion.end - portion.start : source.quantity;
  return formatMergedLine(amount * servings.length, source.unit, source.name, source.prepNote);
}

function addToGroup<K, V>(groups: Map<K, V[]>, key: K, value: V) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

function servingKey(recipeId: Item["recipeId"], serving: string) {
  return JSON.stringify([recipeId, serving]);
}

function expand(
  rows: (DatedSnapshot | Membership)[],
  selected: (serving: string) => boolean,
) {
  const servings = new Map<string, Map<string, Candidate>>();
  for (const entry of rows) {
    const row = "row" in entry ? entry.row : entry;
    const { ingredient, portion, servings: rowServings } = entry.planned;
    const line = ingredient.trim();
    for (const serving of new Set(rowServings)) {
      if (!selected(serving)) continue;
      const key = servingKey(row.recipeId, serving);
      let sources = servings.get(key);
      if (!sources) {
        sources = new Map();
        servings.set(key, sources);
      }
      let candidate = sources.get(line);
      if (!candidate) {
        candidate = { ingredient: line, source: parseSource(line), checked: [], members: [] };
        sources.set(line, candidate);
      }
      if ("row" in entry) candidate.members.push(entry);
      if (row.checked) candidate.checked.push(portion);
    }
  }
  return servings;
}

function compatible(old: Candidate, live: Target) {
  const a = old.source;
  const b = live.source;
  if (!a || !b || a.key !== b.key) return false;
  if (a.quantity === null || b.quantity === null) return a.quantity === b.quantity;
  return a.unit === b.unit || (a.unit !== null && b.unit !== null && canConvertUnits(a.unit, b.unit));
}

function match(candidates: Map<string, Candidate> | undefined, targets: Target[]) {
  const matches = new Map<Target, Candidate>();
  if (!candidates) return matches;
  const exact = new Set<Candidate>();
  for (const target of targets) {
    const candidate = candidates.get(target.ingredient);
    if (!candidate) continue;
    exact.add(candidate);
    matches.set(target, candidate);
  }

  const byTarget = new Map<Target, Candidate[]>();
  const byCandidate = new Map<Candidate, Target[]>();
  for (const target of targets) {
    if (matches.has(target)) continue;
    for (const candidate of candidates.values()) {
      if (exact.has(candidate) || !compatible(candidate, target)) continue;
      addToGroup(byTarget, target, candidate);
      addToGroup(byCandidate, candidate, target);
    }
  }
  for (const [target, eligible] of byTarget) {
    if (eligible.length === 1 && byCandidate.get(eligible[0])?.length === 1) matches.set(target, eligible[0]);
  }
  return matches;
}

function snap(value: number, demand: number) {
  const tolerance = portionTolerance(demand);
  const fromStart = Math.abs(value);
  const fromEnd = Math.abs(value - demand);
  if (fromStart <= tolerance && fromStart <= fromEnd) return 0;
  if (fromEnd <= tolerance) return demand;
  return value;
}

function union(intervals: Portion[], demand: number) {
  const merged: Portion[] = [];
  for (const interval of [...intervals].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const start = snap(interval.start, demand);
    const end = snap(interval.end, demand);
    if (start >= end) continue;
    const last = merged.at(-1);
    if (last && start - last.end <= portionTolerance(demand)) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

function complement(checked: Portion[], demand: number) {
  const open: Portion[] = [];
  let start = 0;
  for (const interval of checked) {
    if (start < interval.start) open.push({ start, end: interval.start });
    start = interval.end;
  }
  if (start < demand) open.push({ start, end: demand });
  return open;
}

function convertPortion(portion: Portion, from: Source, to: Source) {
  if (from.unit === to.unit || !from.unit || !to.unit) return portion;
  return {
    start: convertQuantity(portion.start, from.unit, to.unit),
    end: convertQuantity(portion.end, from.unit, to.unit),
  };
}

/** Keep purchases per serving. On shrink, move displaced coverage into the highest remaining gaps. */
function project(candidate: Candidate | undefined, target: Source, demand: number) {
  const source = candidate?.source;
  const sourceDemand = source?.quantity;
  if (!candidate || !source || !sourceDemand) return [];
  const original = union(candidate.checked.map((portion) =>
    convertPortion(portion ?? { start: 0, end: sourceDemand }, source, target)
  ), demand);

  const retained: Portion[] = [];
  let displaced = 0;
  for (const { start, end } of original) {
    if (start < demand) retained.push({ start, end: Math.min(end, demand) });
    displaced += Math.max(0, end - Math.max(demand, start));
  }
  for (const { start, end } of complement(retained, demand).reverse()) {
    if (displaced <= 0) break;
    const fill = Math.min(displaced, end - start);
    retained.push({ start: end - fill, end });
    displaced -= fill;
  }
  return union(retained, demand);
}

function samePortion(a: Portion | undefined, b: Portion | undefined, demand: number | null | undefined) {
  if (demand == null) return !a && !b;
  const tolerance = portionTolerance(demand);
  return Math.abs((a?.start ?? 0) - (b?.start ?? 0)) <= tolerance &&
    Math.abs((a?.end ?? demand) - (b?.end ?? demand)) <= tolerance;
}

function sameInterval(member: Membership, output: Contribution) {
  const source = parseSource(member.planned.ingredient);
  const target = output.target.source;
  if (!source?.quantity || !target?.quantity) return !source?.quantity && !target?.quantity;
  const portion = member.planned.portion ?? { start: 0, end: source.quantity };
  return samePortion(convertPortion(portion, source, target), output.portion, target.quantity);
}

function compareRows(a: Membership, b: Membership) {
  return a.row._creationTime - b.row._creationTime || a.row._id.localeCompare(b.row._id);
}

function buildChanges(
  rows: Membership[],
  outputs: Contribution[],
  consumed: Map<Row["_id"], Set<string>>,
): PlanChanges {
  const claimed = new Map<Row["_id"], Bucket>();
  const bySource = new Map<string, Bucket[]>();
  const orderedBuckets: Bucket[] = [];
  function key(recipeId: Item["recipeId"], ingredient: string, checked: boolean) {
    return JSON.stringify([recipeId, ingredient, checked]);
  }
  function makeBucket(recipeId: Item["recipeId"], checked: boolean, planned: PlannedIngredient) {
    const bucket = { recipeId, checked, planned };
    addToGroup(bySource, key(recipeId, planned.ingredient, checked), bucket);
    orderedBuckets.push(bucket);
    return bucket;
  }

  // Out-of-scope members keep their original row before any in-scope claims.
  for (const { row, planned } of rows) {
    const used = consumed.get(row._id);
    const servings = planned.servings.filter((serving) => !used?.has(serving));
    if (servings.length) claimed.set(row._id, makeBucket(row.recipeId, row.checked, { ...planned, servings }));
  }

  function fits(bucket: Bucket, output: Contribution) {
    return output.target.source && bucket.planned.ingredient === output.target.ingredient &&
      bucket.checked === output.checked &&
      !bucket.planned.servings.includes(output.serving) &&
      samePortion(bucket.planned.portion, output.portion, output.target.source.quantity);
  }

  function outputBucket(output: Contribution) {
    const { recipeId, checked, target, portion } = output;
    return makeBucket(recipeId, checked, { ingredient: target.ingredient, servings: [], ...(portion && { portion }) });
  }

  function claim(output: Contribution, exact: boolean) {
    for (const member of output.members) {
      if (member.row.checked !== output.checked || (exact && !sameInterval(member, output))) continue;
      const existing = claimed.get(member.row._id);
      if (existing && !fits(existing, output)) continue;
      const bucket = existing ?? outputBucket(output);
      bucket.planned.servings.push(output.serving);
      claimed.set(member.row._id, bucket);
      return true;
    }
    return false;
  }

  // Reserve exact interval matches before letting changed intervals claim a row ID.
  const changed = outputs.filter((output) => !claim(output, true));
  const unclaimed = changed.filter((output) => !claim(output, false));
  for (const output of unclaimed) {
    const compatible = bySource.get(key(output.recipeId, output.target.ingredient, output.checked));
    const bucket = compatible?.find((bucket) => fits(bucket, output)) ?? outputBucket(output);
    bucket.planned.servings.push(output.serving);
  }

  const changes: PlanChanges = { remove: [], update: [], insert: [] };
  for (const { row, planned } of rows) {
    const bucket = claimed.get(row._id);
    if (!bucket) {
      changes.remove.push(row._id);
      continue;
    }
    if (!consumed.has(row._id) && bucket.planned.servings.length === planned.servings.length) continue;
    bucket.planned.servings.sort();
    const text = plannedText(bucket.planned);
    const next = bucket.planned;
    if (text !== row.text || next.ingredient !== planned.ingredient ||
        next.portion?.start !== planned.portion?.start || next.portion?.end !== planned.portion?.end ||
        next.servings.length !== planned.servings.length ||
        next.servings.some((serving, i) => serving !== planned.servings[i])) {
      changes.update.push({ id: row._id, text, planned: next });
    }
  }
  const reused = new Set(claimed.values());
  for (const bucket of orderedBuckets) {
    if (reused.has(bucket)) continue;
    bucket.planned.servings.sort();
    changes.insert.push({ ...bucket, text: plannedText(bucket.planned) });
  }
  return changes;
}

function reconcile(
  rows: Row[],
  selected: (serving: string) => boolean,
  live: Item[],
  snapshots?: DatedSnapshot[],
): PlanChanges {
  const dated = rows.flatMap(({ planned, recipeId, ...row }) => planned && recipeId
    ? [{ row: { ...row, recipeId }, planned }] : []).sort(compareRows);
  const stored = expand(dated, selected);
  const saved = snapshots && expand(snapshots, selected);
  const liveByServing = new Map<string, Item[]>();
  for (const item of live) {
    if (selected(item.serving)) addToGroup(liveByServing, servingKey(item.recipeId, item.serving), item);
  }
  const consumed = new Map<Row["_id"], Set<string>>();
  function consume({ row }: Membership, serving: string) {
    const servings = consumed.get(row._id) ?? new Set<string>();
    servings.add(serving);
    consumed.set(row._id, servings);
  }
  if (!saved) {
    for (const member of dated) {
      for (const serving of member.planned.servings) {
        if (selected(serving)) consume(member, serving);
      }
    }
  }

  const outputs: Contribution[] = [];
  for (const [key, items] of [...liveByServing].sort(([a], [b]) => a.localeCompare(b))) {
    const { recipeId, serving } = items[0];
    const targets = [...new Set(items.map(({ text }) => text.trim()))]
      .sort().map((ingredient) => ({ ingredient, source: parseSource(ingredient) }));
    // Both sides match independently against the entire live source list, including competitors.
    const currentMatches = match(stored.get(key), targets);
    const savedMatches = saved && match(saved.get(key), targets);
    for (const target of targets) {
      const snapshot = savedMatches?.get(target);
      if (saved && !snapshot) continue;
      const current = currentMatches.get(target);
      const members = current?.members ?? [];
      for (const member of members) consume(member, serving);

      const source = target.source;
      const demand = source?.quantity;
      if (!source || demand == null) {
        outputs.push({ recipeId, serving, target, members, checked: Boolean(current?.checked.length || snapshot?.checked.length) });
        continue;
      }

      // Project each side before union so a replay cannot count displaced snapshot credit twice.
      const checked = union([...project(current, source, demand), ...project(snapshot, source, demand)], demand);
      const intervals = [
        ...checked.map((interval) => ({ interval, checked: true })),
        ...complement(checked, demand).map((interval) => ({ interval, checked: false })),
      ].sort((a, b) => a.interval.start - b.interval.start);
      for (const { interval, checked } of intervals) {
        const portion = interval.start === 0 && interval.end === demand ? undefined : interval;
        outputs.push({ recipeId, serving, target, members, portion, checked });
      }
    }
  }
  return buildChanges(dated, outputs, consumed);
}

export function reconcilePlan(rows: Row[], dates: Set<string>, wanted: Item[]): PlanChanges {
  return reconcile(rows, (serving) => dates.has(serving.slice(0, 10)), wanted);
}

export function reconcileUndo(rows: Row[], live: Item[], snapshots: DatedSnapshot[]): PlanChanges {
  return reconcile(rows, () => true, live, snapshots);
}
