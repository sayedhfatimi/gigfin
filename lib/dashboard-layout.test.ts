import { describe, expect, it } from "vitest";
import { seedLayout } from "./dashboard-layout";

const widgets = [
  { id: "stats", pinned: true },
  { id: "today" },
  { id: "trend" },
  { id: "fuel", defaultHidden: true },
  { id: "tax", defaultHidden: true },
];
const DEFAULT = {
  order: ["stats", "today", "trend", "fuel", "tax"],
  hidden: ["fuel", "tax"],
};

describe("seedLayout", () => {
  it("uses the registry defaults with no saved layout", () => {
    expect(seedLayout(null, widgets)).toEqual(DEFAULT);
    expect(seedLayout({}, widgets)).toEqual(DEFAULT);
  });

  it("a timeframe-only save (order: [], hidden: []) still means 'not customised' (R3-07)", () => {
    // What dashboardLayout.save inserts when a new user only changes the
    // timeframe: it used to reveal every default-hidden widget.
    expect(seedLayout({ order: [], hidden: [] }, widgets)).toEqual(DEFAULT);
  });

  it("keeps a customised layout, dropping unknown ids", () => {
    expect(
      seedLayout(
        {
          order: ["trend", "gone", "today", "stats", "fuel", "tax"],
          hidden: ["today", "gone"],
        },
        widgets,
      ),
    ).toEqual({
      order: ["trend", "today", "stats", "fuel", "tax"],
      hidden: ["today"],
    });
  });

  it("an empty hidden list in a customised layout means 'show everything'", () => {
    expect(
      seedLayout(
        { order: ["stats", "today", "trend", "fuel", "tax"], hidden: [] },
        widgets,
      ).hidden,
    ).toEqual([]);
  });

  it("a widget added after the save follows its own default (R3-07)", () => {
    // Saved before "fuel" (default-hidden) and "trend" (shown) existed.
    const out = seedLayout(
      { order: ["today", "stats", "tax"], hidden: [] },
      widgets,
    );
    expect(out.order).toEqual(["today", "stats", "tax", "trend", "fuel"]);
    // "tax" was known and shown by choice; "fuel" is new and default-hidden.
    expect(out.hidden).toEqual(["fuel"]);
  });

  it("tolerates malformed stored values", () => {
    expect(seedLayout({ order: "x", hidden: 3 } as never, widgets)).toEqual(
      DEFAULT,
    );
    const out = seedLayout(
      { order: ["today", 4], hidden: [null, "today"] } as never,
      widgets,
    );
    expect(out.order).toEqual(["today", "stats", "trend", "fuel", "tax"]);
    expect(out.hidden).toEqual(["today", "fuel", "tax"]);
  });
});
