// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// v1 migration: chunked import (R1-12 server side, R2-09), the re-run guard and
// default-vehicle clean-up (R1-13), the internal CLI entry points with no
// secret (R2-18, RX-12), open odometer readings (R4-13) and the shared row
// contracts (R1-09).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { authComponent } from "./auth";
import * as migrate from "./migrate";
import { expectCode, setup, stubAuth } from "./test.helpers";

beforeEach(stubAuth);

const A = "user_a";
const B = "user_b";

const vehicles = [
  { oldId: "v1", label: "My Car", vehicleType: "EV", isDefault: true },
];
const charging = [
  { label: "OVO Home", unitRateMinor: 750, unitRateUnit: "kwh" },
];
const ledger = {
  income: [{ platform: "Uber", amountMinor: 12000, date: "2026-01-10" }],
  expenses: [
    // references the imported vehicle by its old id
    {
      expenseType: "insurance",
      amountMinor: 5000,
      date: "2026-01-05",
      oldVehicleId: "v1",
    },
    // references a vehicle id NOT present in vehicles (orphan)
    {
      expenseType: "parking",
      amountMinor: 200,
      date: "2026-01-06",
      oldVehicleId: "ghost",
    },
  ],
  odometers: [
    {
      date: "2026-01-07",
      startReading: 1000,
      endReading: 1100,
      oldVehicleId: "v1",
    },
  ],
};

type Caller = ReturnType<ReturnType<typeof setup>["as"]>;

async function migrateAs(c: Caller, confirm?: boolean) {
  const start = await c.mutation(api.migrate.importStart, {
    vehicles,
    charging,
    confirm,
  });
  const chunk = await c.mutation(api.migrate.importChunk, {
    runId: start.runId,
    index: 0,
    ...ledger,
  });
  return { start, chunk };
}

describe("importStart + importChunk (browser dialog)", () => {
  it("imports vehicles first, then remaps old vehicle ids in each chunk", async () => {
    const { t, as } = setup();
    const { start, chunk } = await migrateAs(as(A));
    expect(start).toMatchObject({ vehicles: 1, charging: 1, skipped: 0 });
    expect(chunk).toEqual({
      income: 1,
      expenses: 2,
      odometers: 1,
      skipped: 0,
      alreadyImported: false,
    });

    const [vehicle] = await as(A).query(api.vehicles.list, {});
    const expenses = await as(A).query(api.expenses.list, {});
    expect(expenses.find((e) => e.expenseType === "insurance")?.vehicleId).toBe(
      vehicle._id,
    );
    // Orphan references resolve to no vehicle (deliberate, decision note).
    expect(
      expenses.find((e) => e.expenseType === "parking")?.vehicleId,
    ).toBeUndefined();
    const all = await t.run(async (ctx) => [
      ...(await ctx.db.query("income").collect()),
      ...(await ctx.db.query("expenses").collect()),
      ...(await ctx.db.query("odometers").collect()),
      ...(await ctx.db.query("chargingVendors").collect()),
    ]);
    expect(all.every((r) => r.userId === A)).toBe(true);
  });

  it("refuses a chunk for another user's run", async () => {
    const { as } = setup();
    const { start } = await migrateAs(as(A));
    await expectCode(
      as(B).mutation(api.migrate.importChunk, {
        runId: start.runId,
        index: 1,
        ...ledger,
      }),
      "FORBIDDEN",
    );
  });

  it("a large ledger imports in chunks within the transaction limits", async () => {
    const { t, as } = setup({ transactionLimits: true });
    const c = as(A);
    const start = await c.mutation(api.migrate.importStart, {
      vehicles,
      charging,
    });
    const income = Array.from({ length: 1000 }, (_, i) => ({
      platform: "Uber",
      amountMinor: i,
      date: "2026-01-10",
    }));
    for (let k = 0; k < 17; k++) {
      await c.mutation(api.migrate.importChunk, {
        runId: start.runId,
        index: k,
        income,
        expenses: [],
        odometers: [],
      });
    }
    const n = await t.run(
      async (ctx) => (await ctx.db.query("income").collect()).length,
    );
    expect(n).toBe(17_000);
  }, 120_000);
});

describe("resuming a migration after a failure", () => {
  const chunks = [
    { income: ledger.income, expenses: [], odometers: [] },
    { income: [], expenses: ledger.expenses, odometers: [] },
    { income: [], expenses: [], odometers: ledger.odometers },
  ];

  it("re-sending committed chunks of the same run duplicates nothing", async () => {
    const { as } = setup();
    const c = as(A);
    const start = await c.mutation(api.migrate.importStart, {
      vehicles,
      charging,
    });
    // Chunk 0 commits, then the import fails before chunk 1.
    await c.mutation(api.migrate.importChunk, {
      runId: start.runId,
      index: 0,
      ...chunks[0],
    });
    // "Continue import": every chunk again, same run. No CONFIRM_REQUIRED
    // although the account now has ledger data.
    const results = [];
    for (const [index, chunk] of chunks.entries()) {
      results.push(
        await c.mutation(api.migrate.importChunk, {
          runId: start.runId,
          index,
          ...chunk,
        }),
      );
    }
    expect(results.map((r) => r.alreadyImported)).toEqual([true, false, false]);
    // The repeated chunk reports what it imported the first time.
    expect(results[0]).toMatchObject({ income: 1 });
    expect(await c.query(api.income.list, {})).toHaveLength(1);
    expect(await c.query(api.expenses.list, {})).toHaveLength(2);
    expect(await c.query(api.odometers.list, {})).toHaveLength(1);
    const [vehicle] = await c.query(api.vehicles.list, {});
    const insurance = (await c.query(api.expenses.list, {})).find(
      (e) => e.expenseType === "insurance",
    );
    expect(insurance?.vehicleId).toBe(vehicle._id);
  });

  it("a vehicle deleted mid-migration is left off later chunks", async () => {
    const { as } = setup();
    const c = as(A);
    const start = await c.mutation(api.migrate.importStart, {
      vehicles,
      charging,
    });
    const [vehicle] = await c.query(api.vehicles.list, {});
    await c.mutation(api.vehicles.remove, { id: vehicle._id });
    await c.mutation(api.migrate.importChunk, {
      runId: start.runId,
      index: 0,
      ...chunks[1],
    });
    const expenses = await c.query(api.expenses.list, {});
    expect(expenses.every((e) => e.vehicleId === undefined)).toBe(true);
  });

  it("refuses an invalid chunk index", async () => {
    const { as } = setup();
    const start = await as(A).mutation(api.migrate.importStart, {
      vehicles: [],
      charging: [],
    });
    await expectCode(
      as(A).mutation(api.migrate.importChunk, {
        runId: start.runId,
        index: -1,
        ...chunks[0],
      }),
      "INVALID_INPUT",
    );
  });
});

describe("R1-13: re-running the migration", () => {
  it("is refused when the account already has ledger data", async () => {
    const { t, as } = setup();
    await migrateAs(as(A));
    await expectCode(
      as(A).mutation(api.migrate.importStart, { vehicles, charging }),
      "CONFIRM_REQUIRED",
    );
    // Nothing was added by the refused call.
    expect(await as(A).query(api.vehicles.list, {})).toHaveLength(1);
    expect(
      await t.run(
        async (ctx) => (await ctx.db.query("chargingVendors").collect()).length,
      ),
    ).toBe(1);
  });

  it("goes ahead when the caller confirms", async () => {
    const { as } = setup();
    await migrateAs(as(A));
    await migrateAs(as(A), true);
    expect(await as(A).query(api.income.list, {})).toHaveLength(2);
  });

  it("isn't blocked by vehicles alone, or by another user's data", async () => {
    const { as } = setup();
    await migrateAs(as(B));
    await as(A).mutation(api.vehicles.add, {
      label: "Van",
      vehicleType: "DIESEL",
      isDefault: false,
    });
    await migrateAs(as(A));
    expect(await as(A).query(api.income.list, {})).toHaveLength(1);
  });

  it("leaves exactly one default vehicle", async () => {
    const { as } = setup();
    await as(A).mutation(api.vehicles.add, {
      label: "Van",
      vehicleType: "DIESEL",
      isDefault: true,
    });
    await as(A).mutation(api.migrate.importStart, {
      vehicles: [
        ...vehicles,
        { oldId: "v2", label: "Spare", vehicleType: "PETROL", isDefault: true },
      ],
      charging: [],
    });
    const defaults = (await as(A).query(api.vehicles.list, {})).filter(
      (v) => v.isDefault,
    );
    expect(defaults.map((v) => v.label)).toEqual(["My Car"]);
  });
});

describe("row contracts and open readings", () => {
  it("skips and counts rows that break the contracts", async () => {
    const { as } = setup();
    const c = as(A);
    const start = await c.mutation(api.migrate.importStart, {
      vehicles: [
        ...vehicles,
        {
          oldId: "v9",
          label: "Bike",
          vehicleType: "BICYCLE",
          isDefault: false,
        },
      ],
      charging: [
        ...charging,
        { label: "Bad", unitRateMinor: -5, unitRateUnit: "kwh" },
      ],
    });
    expect(start).toMatchObject({ vehicles: 1, charging: 1, skipped: 2 });
    const res = await c.mutation(api.migrate.importChunk, {
      runId: start.runId,
      index: 0,
      income: [
        { platform: "Uber", amountMinor: 100, date: "2026-01-10" },
        { platform: "Uber", amountMinor: 100, date: "2026-02-30" },
        { platform: "", amountMinor: 100, date: "2026-01-10" },
      ],
      expenses: [
        { expenseType: "parking", amountMinor: -5, date: "2026-01-10" },
        { expenseType: "snacks", amountMinor: 5, date: "2026-01-10" },
        {
          expenseType: "fuel_charging",
          amountMinor: 5,
          date: "2026-01-10",
          unitRateUnit: "therm",
        },
      ],
      odometers: [{ date: "2026-01-10", startReading: 10, endReading: 5 }],
    });
    expect(res).toEqual({
      income: 1,
      expenses: 0,
      odometers: 0,
      skipped: 6,
      alreadyImported: false,
    });
  });

  it("rounds fractional v1 unit rates instead of dropping the row", async () => {
    const { as } = setup();
    const c = as(A);
    const start = await c.mutation(api.migrate.importStart, {
      vehicles: [],
      charging: [{ label: "Home", unitRateMinor: 7.5, unitRateUnit: "kwh" }],
    });
    expect(start).toMatchObject({ charging: 1, skipped: 0 });
    const res = await c.mutation(api.migrate.importChunk, {
      runId: start.runId,
      index: 0,
      income: [],
      expenses: [
        {
          expenseType: "fuel_charging",
          amountMinor: 900,
          date: "2026-01-10",
          unitRateMinor: 7.4,
          unitRateUnit: "kwh",
        },
      ],
      odometers: [],
    });
    expect(res).toMatchObject({ expenses: 1, skipped: 0 });
    const [e] = await c.query(api.expenses.list, {});
    expect(e.unitRateMinor).toBe(7);
    const [v] = await c.query(api.chargingVendors.list, {});
    expect(v.unitRateMinor).toBe(8);
  });

  it("imports a v1 reading with no end as open, at most one (R4-13)", async () => {
    const { as } = setup();
    const c = as(A);
    const start = await c.mutation(api.migrate.importStart, {
      vehicles: [],
      charging: [],
    });
    const res = await c.mutation(api.migrate.importChunk, {
      runId: start.runId,
      index: 0,
      income: [],
      expenses: [],
      odometers: [
        { date: "2026-01-07", startReading: 1000 },
        { date: "2026-01-08", startReading: 1100 },
      ],
    });
    expect(res).toMatchObject({ odometers: 1, skipped: 1 });
    const [open] = await c.query(api.odometers.list, {});
    expect(open.endReading).toBeUndefined();
    // It can be closed like any live reading.
    await c.mutation(api.odometers.end, { id: open._id, endReading: 1050 });
  });
});

describe("R2-18: CLI entry points are internal, with no secret", () => {
  it("importForUser and startForUser are internal mutations", () => {
    // biome-ignore lint/suspicious/noExplicitAny: registered-function flags
    const fn = (f: unknown) => f as any;
    expect(fn(migrate.importForUser).isInternal).toBe(true);
    expect(fn(migrate.startForUser).isInternal).toBe(true);
    expect("importMine" in migrate).toBe(false);
  });

  it("imports for an explicit, existing user id", async () => {
    const { t, as } = setup();
    vi.spyOn(authComponent, "getAnyUserById").mockImplementation(
      // biome-ignore lint/suspicious/noExplicitAny: Better Auth user stub
      async (_ctx, id) => (id === A ? ({ _id: A } as any) : null),
    );
    const start = await t.mutation(internal.migrate.startForUser, {
      userId: A,
      vehicles,
      charging,
    });
    expect(start.userId).toBe(A);
    await t.mutation(internal.migrate.importForUser, {
      runId: start.runId,
      index: 0,
      ...ledger,
    });
    expect(await as(A).query(api.income.list, {})).toHaveLength(1);
    await expectCode(
      t.mutation(internal.migrate.startForUser, {
        userId: "nobody",
        vehicles,
        charging,
      }),
      "NOT_FOUND",
    );
  });
});
