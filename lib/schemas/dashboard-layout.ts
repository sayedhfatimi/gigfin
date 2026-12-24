import { z } from "zod";

// Persisted customizable-dashboard layout. Widget ids are opaque strings — the
// client-side widget registry owns the canonical set, and unknown ids are
// tolerated for forward-compatibility. `timeframe` is validated loosely here
// (any string); the client constrains it to a TimeframeKey. Single source of
// truth for both the Convex `dashboardLayout.save` args and client forms. All
// fields are optional so the timeframe and the widget layout can be saved
// independently (save patch-merges).
export const dashboardLayoutFields = {
  order: z.array(z.string()).optional(),
  hidden: z.array(z.string()).optional(),
  timeframe: z.string().optional(),
};

export const dashboardLayoutSchema = z.object(dashboardLayoutFields);

export type DashboardLayoutInput = z.infer<typeof dashboardLayoutSchema>;

// Whether the user has customised the widget layout. The table requires
// `order` and `hidden`, so a timeframe-only save inserts empty arrays; a
// customised layout always saves every widget id in `order`. An empty or
// missing order therefore means "not customised: use the registry defaults"
// (R3-07).
export function hasCustomLayout(
  row: { order?: unknown; hidden?: unknown } | null | undefined,
): boolean {
  return Array.isArray(row?.order) && row.order.length > 0;
}
