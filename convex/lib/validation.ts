import { ConvexError } from "convex/values";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export const MAX_RECIPE_TITLE = 300;
export const MAX_RECIPE_SOURCE_URL = 2048;
export const MAX_RECIPE_IMAGE_URL = 4096;
export const MAX_RECIPE_DATA_URI = 7_500_000;
export const MAX_RECIPE_META = 300;
export const MAX_RECIPE_NOTES = 10_000;
export const MAX_RECIPE_INGREDIENTS = 500;
export const MAX_RECIPE_INGREDIENT_LENGTH = 2000;
export const MAX_RECIPE_INSTRUCTIONS = 500;
export const MAX_RECIPE_INSTRUCTION_LENGTH = 5000;
export const MAX_RECIPE_TAGS = 50;
export const MAX_RECIPE_TAG_LENGTH = 60;
export const MAX_TEMPLATE_NAME = 120;

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_WEEKDAY_KEYS = new Set(["0", "1", "2", "3", "4", "5", "6"]);

/** Validate a YYYY-MM-DD calendar date (rejecting malformed or non-existent dates like 2026-02-30). */
export function assertCalendarDate(date: string, label = "Date"): string {
  const match = CALENDAR_DATE_PATTERN.exec(date);
  if (!match) throw new ConvexError(`${label} must be a valid YYYY-MM-DD date`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new ConvexError(`${label} must be a valid YYYY-MM-DD date`);
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new ConvexError(`${label} must be a valid YYYY-MM-DD date`);
  }
  return date;
}

export function assertWeekdayKey(key: string): void {
  if (!VALID_WEEKDAY_KEYS.has(key)) {
    throw new ConvexError("Template day keys must be 0 through 6");
  }
}

export function assertMaxLength(
  value: string | null | undefined,
  max: number,
  label: string,
): void {
  if (value !== undefined && value !== null && value.length > max) {
    throw new ConvexError(`${label} must be at most ${max} characters`);
  }
}

export function assertImageValue(image: string | null | undefined): void {
  if (image === undefined || image === null) return;
  const max = image.startsWith("data:") ? MAX_RECIPE_DATA_URI : MAX_RECIPE_IMAGE_URL;
  if (image.length > max) {
    throw new ConvexError(`Image must be at most ${max} characters`);
  }
}

export function assertLines(
  lines: string[] | undefined,
  maxItems: number,
  maxLength: number,
  label: string,
): void {
  if (lines === undefined) return;
  if (lines.length > maxItems) {
    throw new ConvexError(`${label} must have at most ${maxItems} items`);
  }
  for (const line of lines) {
    if (line.length > maxLength) {
      throw new ConvexError(`${label} entries must be at most ${maxLength} characters`);
    }
  }
}

export function assertTags(tags: string[] | undefined): void {
  if (tags === undefined) return;
  if (tags.length > MAX_RECIPE_TAGS) {
    throw new ConvexError(`Tags must have at most ${MAX_RECIPE_TAGS} items`);
  }
  for (const tag of tags) {
    if (tag.trim().length === 0 || tag.length > MAX_RECIPE_TAG_LENGTH) {
      throw new ConvexError(`Tags must be 1–${MAX_RECIPE_TAG_LENGTH} characters`);
    }
  }
}

export function assertRating(rating: number | null | undefined): void {
  if (
    rating !== undefined &&
    rating !== null &&
    (rating < 1 || rating > 5 || !Number.isInteger(rating))
  ) {
    throw new ConvexError("Rating must be 1–5");
  }
}

export function normalizeImageContentType(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const cleaned = raw.split(";")[0].trim().toLowerCase();
  return ALLOWED_IMAGE_TYPES.has(cleaned) ? cleaned : null;
}
