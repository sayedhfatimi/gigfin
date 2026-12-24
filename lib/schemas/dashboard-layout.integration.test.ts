// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";

// Resolve the caller from the convex-test identity instead of a Better Auth
// session.
vi.mock("../../convex/lib/owner", async (orig) => {
  const mod = await orig<typeof import("../../convex/lib/owner")>();
  return {
    ...mod,
    // biome-ignore lint/suspicious/noExplicitAny: convex-test ctx
    requireAuthedUserId: async (ctx: any) => {
      const id = await ctx.auth.getUserIdentity();
      if (!id) throw new Error("unauthenticated");
      return id.subject as string;
    },
  };
});

const modules = import.meta.glob("../../convex/**/*.ts");

describe("dashboardLayout (R3-07)", () => {
  it("a timeframe-only first save leaves the widget layout absent", async () => {
    const t = convexTest(schema, modules);
    const user = t.withIdentity({ subject: "user_1" });
    await user.mutation(api.dashboardLayout.save, { timeframe: "weekly" });
    const row = await user.query(api.dashboardLayout.getMine, {});
    expect(row?.timeframe).toBe("weekly");
    expect(row).not.toHaveProperty("order");
    expect(row).not.toHaveProperty("hidden");
  });

  it("returns the layout once the user has customised", async () => {
    const t = convexTest(schema, modules);
    const user = t.withIdentity({ subject: "user_1" });
    await user.mutation(api.dashboardLayout.save, { timeframe: "weekly" });
    await user.mutation(api.dashboardLayout.save, {
      order: ["stats", "today"],
      hidden: [],
    });
    await user.mutation(api.dashboardLayout.save, { timeframe: "monthly" });
    const row = await user.query(api.dashboardLayout.getMine, {});
    expect(row).toMatchObject({
      order: ["stats", "today"],
      hidden: [],
      timeframe: "monthly",
    });
  });
});
