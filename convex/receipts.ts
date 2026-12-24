import { v } from "convex/values";
import { appError, ERROR_CODES } from "./lib/errors";
import { authedMutationV, authedQueryV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

// Receipts use the self-hosted Convex file storage (local, no S3 / cloud).

// How long an upload URL's ticket stays valid for attaching its blob.
const TICKET_TTL_MS = 60 * 60 * 1000;

// Each upload URL comes with a ticket for the caller (R1-08); expired tickets
// of theirs are pruned on the way.
export const generateUploadUrl = authedMutationV({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const expired = await ctx.db
      .query("uploadTickets")
      .withIndex("by_user", (q) =>
        q.eq("userId", ctx.userId).lt("createdAt", now - TICKET_TTL_MS),
      )
      .take(100);
    for (const t of expired) await ctx.db.delete(t._id);
    await ctx.db.insert("uploadTickets", {
      userId: ctx.userId,
      createdAt: now,
    });
    return ctx.storage.generateUploadUrl();
  },
});

// Attach an uploaded blob to one of the caller's expenses. The blob must not
// be attached anywhere yet, and must have been stored after an upload URL the
// caller asked for (consuming that ticket), so a user can't attach, read and
// then delete a blob someone else uploaded (R1-08).
export const attach = authedMutationV({
  args: {
    expenseId: v.id("expenses"),
    storageId: v.id("_storage"),
    mime: v.string(),
  },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.expenseId));
    const blob = await ctx.db.system.get(args.storageId);
    if (!blob) throw appError(ERROR_CODES.NOT_FOUND, "Upload not found.");
    const attached = await ctx.db
      .query("receipts")
      .withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
      .first();
    if (attached) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        "That upload is already attached to a receipt.",
      );
    }
    const ticket = await ctx.db
      .query("uploadTickets")
      .withIndex("by_user", (q) =>
        q
          .eq("userId", ctx.userId)
          .gte("createdAt", blob._creationTime - TICKET_TTL_MS)
          .lte("createdAt", blob._creationTime),
      )
      // The latest ticket issued before the blob was stored: the one its
      // upload most likely used, so concurrent uploads each keep theirs.
      .order("desc")
      .first();
    if (!ticket) {
      throw appError(
        ERROR_CODES.FORBIDDEN,
        "That upload doesn't belong to you.",
      );
    }
    await ctx.db.delete(ticket._id);
    return ctx.db.insert("receipts", {
      userId: ctx.userId,
      expenseId: args.expenseId,
      storageId: args.storageId,
      mime: args.mime,
      uploadedAt: Date.now(),
    });
  },
});

export const getForExpense = authedQueryV({
  args: { expenseId: v.id("expenses") },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.expenseId));
    const receipts = await ctx.db
      .query("receipts")
      .withIndex("by_expense", (q) => q.eq("expenseId", args.expenseId))
      .collect();
    return Promise.all(
      receipts.map(async (r) => ({
        _id: r._id,
        mime: r.mime,
        url: await ctx.storage.getUrl(r.storageId),
      })),
    );
  },
});

export const remove = authedMutationV({
  args: { id: v.id("receipts") },
  handler: async (ctx, args) => {
    const receipt = requireOwner(ctx.userId, await ctx.db.get(args.id));
    await ctx.storage.delete(receipt.storageId);
    await ctx.db.delete(args.id);
  },
});
