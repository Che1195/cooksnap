import { ConvexError } from "convex/values";

/** Maximum trimmed item text length in UTF-16 code units. */
export const MAX_TEXT = 500;

export function checkText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TEXT) {
    throw new ConvexError(`Item text must be 1–${MAX_TEXT} characters`);
  }
  return trimmed;
}
