import { mutation } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import { requireUser } from "./lib/auth";
import { CAPTURE_RESERVED_MICROS } from "../src/lib/recipe-capture-policy";
import {
  getServerProofSecret,
  verifyServerProof,
} from "../src/lib/server-proof";

const IMPORT_ID_PATTERN = /^[a-zA-Z0-9_-]{16,100}$/;
const MONTHLY_BUDGET_MICROS = 5_000_000;

function currentMonth(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}

/**
 * Per-user source admission: enforces duplicate rejection and per-user rate
 * limits without mutating the shared monthly analysis budget.
 */
export const admit = mutation({
  args: { importId: v.string() },
  handler: async (ctx, { importId }) => {
    const user = await requireUser(ctx);
    if (!IMPORT_ID_PATTERN.test(importId)) {
      throw new ConvexError("Invalid import ID");
    }
    if (
      await ctx.db
        .query("importAttempts")
        .withIndex("by_user_key", (q) =>
          q.eq("userId", user._id).eq("idempotencyKey", importId),
        )
        .unique()
    ) {
      return { allowed: false, reason: "duplicate", retryAfter: 0 };
    }
    const now = Date.now();
    const recent = await ctx.db
      .query("importAttempts")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .filter((q) => q.gte(q.field("_creationTime"), now - 86_400_000))
      .collect();
    if (
      recent.length >= 20 ||
      recent.filter((a) => a._creationTime > now - 60_000).length >= 3
    ) {
      return {
        allowed: false,
        reason: "rate",
        retryAfter: recent.length >= 20 ? 86400 : 60,
      };
    }
    const month = currentMonth(now);
    const budget = await ctx.db
      .query("importBudgets")
      .withIndex("by_month", (q) => q.eq("month", month))
      .unique();
    if ((budget?.reservedMicros ?? 0) + CAPTURE_RESERVED_MICROS > MONTHLY_BUDGET_MICROS) {
      return { allowed: false, reason: "budget", retryAfter: 86400 };
    }
    await ctx.db.insert("importAttempts", {
      userId: user._id,
      idempotencyKey: importId,
      month,
      reservedMicros: 0,
      analysisState: "admitted",
    });
    return { allowed: true, reason: "admitted", retryAfter: 0 };
  },
});

/**
 * Server-controlled shared analysis budget reservation, called immediately
 * before provider work begins. Direct client calls fail closed without a valid
 * server-signed proof.
 */
export const reserveAnalysis = mutation({
  args: { importId: v.string(), serverProof: v.string() },
  handler: async (ctx, { importId, serverProof }) => {
    const user = await requireUser(ctx);
    if (!IMPORT_ID_PATTERN.test(importId)) {
      throw new ConvexError("Invalid import ID");
    }
    const secret = getServerProofSecret();
    if (!secret) throw new ConvexError("Server reservation is not configured");
    const valid = await verifyServerProof(
      "import:reserve",
      user.clerkId,
      importId,
      serverProof,
      secret,
    );
    if (!valid) throw new ConvexError("Unauthorized server reservation");

    const attempt = await ctx.db
      .query("importAttempts")
      .withIndex("by_user_key", (q) =>
        q.eq("userId", user._id).eq("idempotencyKey", importId),
      )
      .unique();
    if (!attempt) throw new ConvexError("Import attempt not found");
    if (attempt.analysisState !== "admitted" || attempt.reservedMicros > 0) {
      return { allowed: false, reason: "duplicate", retryAfter: 0 };
    }

    const month = currentMonth();
    const budget = await ctx.db
      .query("importBudgets")
      .withIndex("by_month", (q) => q.eq("month", month))
      .unique();
    const reservedMicros = (budget?.reservedMicros ?? 0) + CAPTURE_RESERVED_MICROS;
    if (reservedMicros > MONTHLY_BUDGET_MICROS) {
      return { allowed: false, reason: "budget", retryAfter: 86400 };
    }
    if (budget) await ctx.db.patch(budget._id, { reservedMicros });
    else await ctx.db.insert("importBudgets", { month, reservedMicros });
    await ctx.db.patch(attempt._id, {
      month,
      reservedMicros: CAPTURE_RESERVED_MICROS,
      analysisState: "reserved",
    });
    return { allowed: true, reason: "reserved", retryAfter: 0 };
  },
});

/**
 * Server-controlled release for reservations positively known to be unused
 * (for example, aborted or rejected before model generation begins).
 */
export const releaseAnalysis = mutation({
  args: { importId: v.string(), serverProof: v.string() },
  handler: async (ctx, { importId, serverProof }) => {
    const user = await requireUser(ctx);
    if (!IMPORT_ID_PATTERN.test(importId)) {
      throw new ConvexError("Invalid import ID");
    }
    const secret = getServerProofSecret();
    if (!secret) throw new ConvexError("Server reservation is not configured");
    const valid = await verifyServerProof(
      "import:release",
      user.clerkId,
      importId,
      serverProof,
      secret,
    );
    if (!valid) throw new ConvexError("Unauthorized server reservation");

    const attempt = await ctx.db
      .query("importAttempts")
      .withIndex("by_user_key", (q) =>
        q.eq("userId", user._id).eq("idempotencyKey", importId),
      )
      .unique();
    if (!attempt || attempt.analysisState !== "reserved" || attempt.reservedMicros <= 0) {
      return { released: false };
    }

    const budget = await ctx.db
      .query("importBudgets")
      .withIndex("by_month", (q) => q.eq("month", attempt.month))
      .unique();
    if (budget) {
      await ctx.db.patch(budget._id, {
        reservedMicros: Math.max(0, budget.reservedMicros - attempt.reservedMicros),
      });
    }
    await ctx.db.patch(attempt._id, {
      reservedMicros: 0,
      analysisState: "released",
    });
    return { released: true };
  },
});
