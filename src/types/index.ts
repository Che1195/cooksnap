import type { RecipeInterpretation } from "../lib/recipe-interpretation";

export interface Recipe {
  id: string;
  title: string;
  image: string | null;
  ingredients: string[];
  instructions: string[];
  interpretation?: RecipeInterpretation;
  sourceUrl: string;
  tags: string[];
  createdAt: string;

  // Metadata (optional, extracted when available)
  prepTime?: string | null;
  cookTime?: string | null;
  totalTime?: string | null;
  servings?: string | null;
  author?: string | null;
  cuisineType?: string | null;
  difficulty?: "Easy" | "Medium" | "Hard" | null;
  rating?: number | null;
  isFavorite?: boolean;
  notes?: string | null;
}

export interface ScrapedRecipe {
  title: string;
  image: string | null;
  ingredients: string[];
  instructions: string[];
  interpretation?: RecipeInterpretation;

  // Metadata (optional)
  prepTime?: string | null;
  cookTime?: string | null;
  totalTime?: string | null;
  servings?: string | null;
  author?: string | null;
  cuisineType?: string | null;
}

export interface RecipeCaptureResult extends ScrapedRecipe {
  importId: string;
  warnings: string[];
  needsReview: boolean;
}

export interface MealSlotEntry {
  recipeId: string;
  isLeftover: boolean;
  position: number;
}

export interface MealPlanDay {
  breakfast: MealSlotEntry[];
  lunch: MealSlotEntry[];
  dinner: MealSlotEntry[];
  snack: MealSlotEntry[];
}

export interface MealPlan {
  [isoDate: string]: MealPlanDay;
}

export interface PlannedIngredient {
  ingredient: string;
  servings: string[];
  /** Half-open interval per serving in source units. Omitted for the whole source. */
  portion?: { start: number; end: number };
}

export interface ShoppingItem {
  id: string;
  text: string;
  checked: boolean;
  recipeId?: string;
  planned?: PlannedIngredient;
}

export interface GroceryItem {
  id: string;
  text: string;
  checked: boolean;
}

export type MealSlot = "breakfast" | "lunch" | "dinner" | "snack";

export interface MealTemplate {
  id: string;
  name: string;
  days: Record<number, MealPlanDay>;
  createdAt: string;
}

export interface Profile {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
  reviewBeforeSaving: boolean;
}

export interface RecipeGroup {
  id: string;
  name: string;
  icon: string | null;
  sortOrder: number;
  isDefault: boolean;
  createdAt: string;
}

export interface RecipeGroupMember {
  id: string;
  groupId: string;
  recipeId: string;
  addedAt: string;
}

export type FeedbackKind = "issue" | "feature";
export type IssueReportSeverity = "low" | "medium" | "high";
export type IssueReportStatus = "open" | "in_progress" | "resolved";

export interface IssueReport {
  kind: FeedbackKind;
  id: string;
  reporterId: string;
  reporterEmail: string | null;
  title: string;
  description: string;
  steps: string | null;
  expected: string | null;
  actual: string | null;
  pageUrl: string | null;
  severity: IssueReportSeverity;
  status: IssueReportStatus;
  createdAt: string;
  updatedAt: string;
}
