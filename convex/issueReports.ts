import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireUser } from "./lib/auth";
import { toIssue } from "./lib/shape";
import { feedbackKind, issueStatus, severity } from "./schema";
import type { IssueReport } from "../src/types";

function cap(value: string | undefined, max: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (value.length > max) throw new ConvexError(`${label} must be at most ${max} characters`);
  return value;
}

const MAX_REPORTS_LIST = 200;
const MAX_REPORTS_PER_DAY = 20;

export const list = query({
  args: {},
  handler: async (ctx): Promise<IssueReport[]> => {
    const user = await requireUser(ctx);
    const member = await ctx.db
      .query("issueReportMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .unique();
    const docs = member
      ? await ctx.db.query("issueReports").order("desc").take(MAX_REPORTS_LIST)
      : await ctx.db
          .query("issueReports")
          .withIndex("by_reporter", (q) => q.eq("reporterId", user._id))
          .order("desc")
          .take(MAX_REPORTS_LIST);
    return docs.map(toIssue);
  },
});

export const create = mutation({
  args: {
    kind: v.optional(feedbackKind),
    title: v.string(),
    description: v.string(),
    steps: v.optional(v.string()),
    expected: v.optional(v.string()),
    actual: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    severity,
  },
  handler: async (ctx, args): Promise<Id<"issueReports">> => {
    const user = await requireUser(ctx);
    const title = args.title.trim();
    const description = args.description.trim();
    if (title.length === 0 || title.length > 120) throw new ConvexError("Title must be 1–120 characters");
    if (description.length === 0 || description.length > 2000) throw new ConvexError("Description must be 1–2000 characters");
    const since = Date.now() - 86_400_000;
    const recent = await ctx.db
      .query("issueReports")
      .withIndex("by_reporter", (q) =>
        q.eq("reporterId", user._id).gte("_creationTime", since),
      )
      .take(MAX_REPORTS_PER_DAY);
    if (recent.length >= MAX_REPORTS_PER_DAY) {
      throw new ConvexError("Daily feedback limit reached. Please try again tomorrow.");
    }
    return ctx.db.insert("issueReports", {
      kind: args.kind ?? "issue",
      reporterId: user._id,
      reporterEmail: user.email,
      title,
      description,
      steps: cap(args.steps, 2000, "Steps"),
      expected: cap(args.expected, 1000, "Expected"),
      actual: cap(args.actual, 1000, "Actual"),
      pageUrl: cap(args.pageUrl, 2000, "Page URL"),
      severity: args.severity,
      status: "open",
    });
  },
});

export const setStatus = mutation({
  args: { id: v.id("issueReports"), status: issueStatus },
  handler: async (ctx, { id, status }) => {
    const user = await requireUser(ctx);
    const member = await ctx.db.query("issueReportMembers").withIndex("by_user", (q) => q.eq("userId", user._id)).unique();
    if (!member) throw new ConvexError("Only issue members can change status");
    const doc = await ctx.db.get(id);
    if (!doc) throw new ConvexError("Issue not found");
    await ctx.db.patch(id, { status });
  },
});
