import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireUser } from "./lib/auth";
import { checkText } from "./lib/text";
import type { GroceryItem } from "../src/types";

export const list = query({
  args: {},
  handler: async (ctx): Promise<GroceryItem[]> => {
    const user = await requireUser(ctx);
    const rows = await ctx.db.query("groceryItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    return rows.map((r) => ({ id: r._id, text: r.text, checked: r.checked }));
  },
});

export const add = mutation({
  args: { text: v.string() },
  handler: async (ctx, { text }): Promise<Id<"groceryItems">> => {
    const user = await requireUser(ctx);
    return ctx.db.insert("groceryItems", { userId: user._id, text: checkText(text), checked: false });
  },
});

export const toggle = mutation({
  args: { id: v.id("groceryItems") },
  handler: async (ctx, { id }) => {
    const user = await requireUser(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== user._id) throw new ConvexError("Item not found");
    await ctx.db.patch(id, { checked: !row.checked });
  },
});

export const uncheckAll = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    for (const row of await ctx.db.query("groceryItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) {
      if (row.checked) await ctx.db.patch(row._id, { checked: false });
    }
  },
});

export const clearChecked = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    for (const row of await ctx.db.query("groceryItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) {
      if (row.checked) await ctx.db.delete(row._id);
    }
  },
});

export const clear = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    for (const row of await ctx.db.query("groceryItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) await ctx.db.delete(row._id);
  },
});

/** Appends items without clearing the list — the undo path for a clear. */
export const addBack = mutation({
  args: { items: v.array(v.object({ text: v.string(), checked: v.boolean() })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    for (const item of items) await ctx.db.insert("groceryItems", { userId: user._id, text: checkText(item.text), checked: item.checked });
  },
});

/** REPLACES the whole list. */
export const restore = mutation({
  args: { items: v.array(v.object({ text: v.string(), checked: v.boolean() })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    for (const row of await ctx.db.query("groceryItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) await ctx.db.delete(row._id);
    for (const item of items) await ctx.db.insert("groceryItems", { userId: user._id, text: checkText(item.text), checked: item.checked });
  },
});
