// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// v1 migration: chunked import (R1-12 server side, R2-09), resumable runs
// checked by content hash, the re-run guard and default-vehicle clean-up
// (R1-13), the internal CLI entry points with no secret (R2-18, RX-12), open
// odometer readings (R4-13) and the shared row contracts (R1-09).
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type MigrationLedger,
  type MigrationPayload,
  migrationChunks,
  payloadHash,
} from "../lib/migrate-v1";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { authComponent } from "./auth";
import * as migrate from "./migrate";
import { expectCode, setup, stubAuth } from "./test.helpers";

beforeEach(stubAuth);

const A = "user_a";
const B = "user_b";

const vehicles = [
  { oldId: "v1", label: "My Car", vehicleType: "EV" as const, isDefault: true },
];
const charging = [
  { label: "OVO Home", unitRateMinor: 750, unitRateUnit: "kwh" as const },
];
const ledger: MigrationLedger = {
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
const payload: MigrationPayload = { vehicles, charging, ...ledger, dropped: 0 };

// The sample ledger in three chunks.
const chunks: MigrationLedger[] = [
  { income: ledger.income, expenses: [], odometers: [] },
  { income: [], expenses: ledger.expenses, odometers: [] },
  { income: [], expenses: [], odometers: ledger.odometers },
];

type Caller = ReturnType<ReturnType<typeof setup>["as"]>;
type Start = { runId: Id<"migrationRuns">; hash: string; chunkCount: number };

// importStart for a payload split into `parts`, with test-friendly typing:
// rows are sent as given so the server's per-row checks can be exercised.
async function start(
  c: Caller,
  data: {
    vehicles?: unknown[];
    charging?: unknown[];
    parts?: MigrationLedger[];
    confirm?: boolean;
    hashOf?: MigrationPayload;
  } = {},
): Promise<Start & { vehicles: number; charging: number; skipped: number }> {
  const hash = await payloadHash(data.hashOf ?? payload);
  const chunkCount = (data.parts ?? chunks).length;
  const res = await c.mutation(api.migrate.importStart, {
    // biome-ignore lint/suspicious/noExplicitAny: raw rows under test
    vehicles: (data.vehicles ?? vehicles) as any,
    // biome-ignore lint/suspicious/noExplicitAny: raw rows under test
    charging: (data.charging ?? charging) as any,
    payloadHash: hash,
    chunkCount,
    confirm: data.confirm,
  });
  return { ...res, hash, chunkCount };
}

function send(c: Caller, s: Start, index: number, part: unknown) {
  return c.mutation(api.migrate.importChunk, {
    runId: s.runId,
    payloadHash: s.hash,
    chunkCount: s.chunkCount,
    index,
    // biome-ignore lint/suspicious/noExplicitAny: raw rows under test
    ...(part as any),
  });
}

async function importAll(c: Caller, confirm?: boolean) {
  const s = await start(c, { confirm });
  const results = [];
  for (const [i, part] of chunks.entries())
    results.push(await send(c, s, i, part));
  return { start: s, results };
}

describe("importStart + importChunk (browser dialog)", () => {
  it("imports vehicles first, then remaps old vehicle ids in each chunk", async () => {
    const { t, as } = setup();
    const { start: s, results } = await importAll(as(A));
    expect(s).toMatchObject({ vehicles: 1, charging: 1, skipped: 0 });
    expect(results.map((r) => [r.income, r.expenses, r.odometers])).toEqual([
      [1, 0, 0],
      [0, 2, 0],
      [0, 0, 1],
    ]);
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
    // Every chunk in: the run is finished.
    expect(await as(A).query(api.migrate.unfinishedRun, {})).toBeNull();
  });

  it("refuses a chunk for another user's run", async () => {
    const { as } = setup();
    const s = await start(as(A));
    await expectCode(send(as(B), s, 0, chunks[0]), "FORBIDDEN");
  });

  it("a large ledger imports in chunks within the transaction limits", async () => {
    const { t, as } = setup({ transactionLimits: true });
    const c = as(A);
    const income = Array.from({ length: 1000 }, (_, i) => ({
      platform: "Uber",
      amountMinor: i,
      date: "2026-01-10",
    }));
    const parts = Array.from({ length: 17 }, () => ({
      income,
      expenses: [],
      odometers: [],
    }));
    const s = await start(c, { parts });
    for (const [k, part] of parts.entries()) await send(c, s, k, part);
    const n = await t.run(
      async (ctx) => (await ctx.db.query("income").collect()).length,
    );
    expect(n).toBe(17_000);
  }, 120_000);
});

describe("resuming a migration after a failure", () => {
  it("re-sending committed chunks of the same run duplicates nothing", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    // Chunk 0 commits, then the import fails before chunk 1.
    await send(c, s, 0, chunks[0]);
    // "Continue import": every chunk again, same run. No CONFIRM_REQUIRED
    // although the account now has ledger data.
    const results = [];
    for (const [i, part] of chunks.entries())
      results.push(await send(c, s, i, part));
    expect(results.map((r) => r.alreadyImported)).toEqual([true, false, false]);
    // The repeated chunk reports what it imported the first time.
    expect(results[0]).toMatchObject({ income: 1 });
    expect(await c.query(api.income.list, {})).toHaveLength(1);
    expect(await c.query(api.expenses.list, {})).toHaveLength(2);
    expect(await c.query(api.odometers.list, {})).toHaveLength(1);
  });

  it("a reload finds the unfinished run with its committed chunks", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    await send(c, s, 0, chunks[0]);
    await send(c, s, 2, chunks[2]);
    const run = await c.query(api.migrate.unfinishedRun, {});
    expect(run).toMatchObject({
      runId: s.runId,
      payloadHash: s.hash,
      chunkCount: 3,
      vehicles: 1,
      charging: 1,
      imported: { income: 1, expenses: 0, odometers: 1 },
    });
    expect(run?.committedIndices.sort()).toEqual([0, 2]);
    expect(typeof run?.createdAt).toBe("number");
    // Another user sees nothing.
    expect(await as(B).query(api.migrate.unfinishedRun, {})).toBeNull();
  });

  it("refuses a different file, or a changed chunk, for the same run", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    await send(c, s, 0, chunks[0]);
    // Another file: its payload hash differs from the run's.
    const other = { ...s, hash: "0".repeat(64) };
    await expectCode(send(c, other, 1, chunks[1]), "INVALID_INPUT");
    // Same payload hash claimed, but chunk 0's rows differ from the committed.
    await expectCode(
      send(c, s, 0, {
        income: [{ platform: "Bolt", amountMinor: 1, date: "2026-01-10" }],
        expenses: [],
        odometers: [],
      }),
      "INVALID_INPUT",
    );
    expect(await c.query(api.income.list, {})).toHaveLength(1);
  });

  it("refuses a chunk sent with a different batch count", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    await send(c, s, 0, chunks[0]);
    await expectCode(
      send(c, { ...s, chunkCount: 4 }, 1, chunks[1]),
      "INVALID_INPUT",
    );
    const err = await send(c, { ...s, chunkCount: 4 }, 1, chunks[1]).catch(
      (e) => e,
    );
    expect(err.data.message).toMatch(/3 batches/);
  });

  it("a run started by the CLI can be continued in the browser", async () => {
    const { t, as } = setup();
    vi.spyOn(authComponent, "getAnyUserById").mockImplementation(
      // biome-ignore lint/suspicious/noExplicitAny: Better Auth user stub
      async (_ctx, id) => (id === A ? ({ _id: id } as any) : null),
    );
    // A file big enough for several chunks, chunked by the shared chunker
    // both tools use.
    const big: MigrationPayload = {
      vehicles: [],
      charging: [],
      income: Array.from({ length: 2500 }, (_, i) => ({
        platform: "Uber",
        amountMinor: i,
        date: "2026-01-10",
      })),
      expenses: [],
      odometers: [],
      dropped: 0,
    };
    const parts = migrationChunks(big);
    expect(parts).toHaveLength(3);
    const hash = await payloadHash(big);
    // The CLI starts the run and commits chunk 0, then stops.
    const cli = await t.mutation(internal.migrate.startForUser, {
      userId: A,
      vehicles: [],
      charging: [],
      payloadHash: hash,
      chunkCount: parts.length,
    });
    await t.mutation(internal.migrate.importForUser, {
      runId: cli.runId,
      payloadHash: hash,
      chunkCount: parts.length,
      index: 0,
      ...parts[0],
    });
    // The browser dialog finds the run and continues it with the same file.
    const c = as(A);
    const run = await c.query(api.migrate.unfinishedRun, {});
    expect(run).toMatchObject({ payloadHash: hash, chunkCount: parts.length });
    for (const [index, part] of parts.entries()) {
      await c.mutation(api.migrate.importChunk, {
        runId: cli.runId,
        payloadHash: hash,
        chunkCount: parts.length,
        index,
        ...part,
      });
    }
    expect(await c.query(api.migrate.unfinishedRun, {})).toBeNull();
    expect(
      await t.run(
        async (ctx) => (await ctx.db.query("income").collect()).length,
      ),
    ).toBe(2500);
  });

  it("refuses a new run while one is unfinished, until it is discarded", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    await expectCode(start(c, { confirm: true }), "MIGRATION_IN_PROGRESS");
    await c.mutation(api.migrate.discardRun, { runId: s.runId });
    expect(await c.query(api.migrate.unfinishedRun, {})).toBeNull();
    // A discarded run can't be continued.
    await expectCode(send(c, s, 0, chunks[0]), "INVALID_INPUT");
    // Its vehicles and vendors went in, so a new run needs confirmation.
    await expectCode(start(c), "CONFIRM_REQUIRED");
    await start(c, { confirm: true });
  });

  it("only the owner can discard a run", async () => {
    const { as } = setup();
    const s = await start(as(A));
    await expectCode(
      as(B).mutation(api.migrate.discardRun, { runId: s.runId }),
      "FORBIDDEN",
    );
  });

  it("a failure on chunk 0 then a plain re-run can't duplicate vehicles", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    // Chunk 0 never committed; the user discards and starts again.
    await c.mutation(api.migrate.discardRun, { runId: s.runId });
    await expectCode(start(c), "CONFIRM_REQUIRED");
    expect(await c.query(api.vehicles.list, {})).toHaveLength(1);
  });

  it("a vehicle deleted mid-migration is left off later chunks", async () => {
    const { as } = setup();
    const c = as(A);
    const s = await start(c);
    const [vehicle] = await c.query(api.vehicles.list, {});
    await c.mutation(api.vehicles.remove, { id: vehicle._id });
    await send(c, s, 1, chunks[1]);
    const expenses = await c.query(api.expenses.list, {});
    expect(expenses.every((e) => e.vehicleId === undefined)).toBe(true);
  });

  it("refuses an invalid chunk index", async () => {
    const { as } = setup();
    const s = await start(as(A));
    await expectCode(send(as(A), s, -1, chunks[0]), "INVALID_INPUT");
    await expectCode(send(as(A), s, 3, chunks[0]), "INVALID_INPUT");
  });
});

describe("chunk hashes in the Convex runtime", () => {
  it("store the same SHA-256 as before for the same rows", async () => {
    const { t, as } = setup();
    const c = as(A);
    const part = {
      income: [{ platform: "Uber", amountMinor: 1200, date: "2026-01-10" }],
      expenses: [
        {
          expenseType: "parking" as const,
          amountMinor: 200,
          date: "2026-01-06",
          notes: "領収書 ملاحظة",
        },
      ],
      odometers: [{ date: "2026-01-07", startReading: 1000 }],
    };
    const s = await start(c, { vehicles: [], charging: [], parts: [part] });
    await send(c, s, 0, part);
    const [stored] = await t.run((ctx) =>
      ctx.db.query("migrationChunks").collect(),
    );
    // Recorded from the Web Crypto implementation (lib/migrate-v1.test.ts).
    expect(stored.hash).toBe(
      "2b6d3a3e885bf0e68bebb4cba60d1cad376fadceaaaf697cc9df8dfa1da37596",
    );
  });
});

describe("R1-13: re-running the migration", () => {
  it("is refused when the account already has ledger data", async () => {
    const { t, as } = setup();
    await as(A).mutation(api.income.add, {
      platform: "Uber",
      amountMinor: 100,
      date: "2026-01-01",
    });
    await expectCode(start(as(A)), "CONFIRM_REQUIRED");
    // Nothing was added by the refused call.
    expect(await as(A).query(api.vehicles.list, {})).toHaveLength(0);
    expect(
      await t.run(
        async (ctx) => (await ctx.db.query("chargingVendors").collect()).length,
      ),
    ).toBe(0);
  });

  it("is refused after a finished run, and goes ahead when confirmed", async () => {
    const { as } = setup();
    await importAll(as(A));
    await expectCode(start(as(A)), "CONFIRM_REQUIRED");
    await importAll(as(A), true);
    expect(await as(A).query(api.income.list, {})).toHaveLength(2);
  });

  it("isn't blocked by vehicles alone, or by another user's data", async () => {
    const { as } = setup();
    await importAll(as(B));
    await as(A).mutation(api.vehicles.add, {
      label: "Van",
      vehicleType: "DIESEL",
      isDefault: false,
    });
    await importAll(as(A));
    expect(await as(A).query(api.income.list, {})).toHaveLength(1);
  });

  it("leaves exactly one default vehicle", async () => {
    const { as } = setup();
    await as(A).mutation(api.vehicles.add, {
      label: "Van",
      vehicleType: "DIESEL",
      isDefault: true,
    });
    await start(as(A), {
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
    const part = {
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
    };
    const s = await start(c, {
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
      parts: [part as MigrationLedger],
    });
    expect(s).toMatchObject({ vehicles: 1, charging: 1, skipped: 2 });
    expect(await send(c, s, 0, part)).toEqual({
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
    const part = {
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
    };
    const s = await start(c, {
      vehicles: [],
      charging: [{ label: "Home", unitRateMinor: 7.5, unitRateUnit: "kwh" }],
      parts: [part as MigrationLedger],
    });
    expect(s).toMatchObject({ charging: 1, skipped: 0 });
    expect(await send(c, s, 0, part)).toMatchObject({
      expenses: 1,
      skipped: 0,
    });
    const [e] = await c.query(api.expenses.list, {});
    expect(e.unitRateMinor).toBe(7);
    const [v] = await c.query(api.chargingVendors.list, {});
    expect(v.unitRateMinor).toBe(8);
  });

  it("imports a v1 reading with no end as open, at most one (R4-13)", async () => {
    const { as } = setup();
    const c = as(A);
    const part = {
      income: [],
      expenses: [],
      odometers: [
        { date: "2026-01-07", startReading: 1000 },
        { date: "2026-01-08", startReading: 1100 },
      ],
    };
    const s = await start(c, { vehicles: [], charging: [], parts: [part] });
    expect(await send(c, s, 0, part)).toMatchObject({
      odometers: 1,
      skipped: 1,
    });
    const [open] = await c.query(api.odometers.list, {});
    expect(open.endReading).toBeUndefined();
    // It can be closed like any live reading.
    await c.mutation(api.odometers.end, { id: open._id, endReading: 1050 });
  });
});

describe("R2-18: CLI entry points are internal, with no secret", () => {
  it("the CLI functions are internal mutations", () => {
    // biome-ignore lint/suspicious/noExplicitAny: registered-function flags
    const fn = (f: unknown) => f as any;
    for (const f of [
      migrate.startForUser,
      migrate.importForUser,
      migrate.resumeForUser,
      migrate.discardForUser,
    ]) {
      expect(fn(f).isInternal).toBe(true);
    }
    expect("importMine" in migrate).toBe(false);
  });

  it("imports, resumes and refuses for an explicit user id", async () => {
    const { t, as } = setup();
    vi.spyOn(authComponent, "getAnyUserById").mockImplementation(
      // biome-ignore lint/suspicious/noExplicitAny: Better Auth user stub
      async (_ctx, id) => ([A, B].includes(id) ? ({ _id: id } as any) : null),
    );
    const hash = await payloadHash(payload);
    const s = await t.mutation(internal.migrate.startForUser, {
      userId: A,
      vehicles,
      charging,
      payloadHash: hash,
      chunkCount: chunks.length,
    });
    expect(s.userId).toBe(A);
    await t.mutation(internal.migrate.importForUser, {
      runId: s.runId,
      payloadHash: hash,
      chunkCount: chunks.length,
      index: 0,
      ...chunks[0],
    });
    // Resume: the run must be the named account's, with the same file.
    const resumed = await t.mutation(internal.migrate.resumeForUser, {
      userId: A,
      runId: s.runId,
      payloadHash: hash,
      chunkCount: chunks.length,
    });
    expect(resumed.committedIndices).toEqual([0]);
    await expectCode(
      t.mutation(internal.migrate.resumeForUser, {
        userId: B,
        runId: s.runId,
        payloadHash: hash,
        chunkCount: chunks.length,
      }),
      "FORBIDDEN",
    );
    await expectCode(
      t.mutation(internal.migrate.resumeForUser, {
        userId: A,
        runId: s.runId,
        payloadHash: "0".repeat(64),
        chunkCount: chunks.length,
      }),
      "INVALID_INPUT",
    );
    // Same file, different batch count: says so, not "a different file".
    const countErr = await t
      .mutation(internal.migrate.resumeForUser, {
        userId: A,
        runId: s.runId,
        payloadHash: hash,
        chunkCount: chunks.length + 1,
      })
      .catch((e) => e);
    expect(countErr.data.code).toBe("INVALID_INPUT");
    expect(countErr.data.message).toMatch(/batches/);
    expect(countErr.data.message).not.toMatch(/same v1 file/);
    expect(await as(A).query(api.income.list, {})).toHaveLength(1);
    await expectCode(
      t.mutation(internal.migrate.startForUser, {
        userId: "nobody",
        vehicles,
        charging,
        payloadHash: hash,
        chunkCount: 1,
      }),
      "NOT_FOUND",
    );
    // The unfinished run blocks a new one until the CLI discards it.
    await expectCode(
      t.mutation(internal.migrate.startForUser, {
        userId: A,
        vehicles,
        charging,
        payloadHash: hash,
        chunkCount: 1,
        confirm: true,
      }),
      "MIGRATION_IN_PROGRESS",
    );
    await t.mutation(internal.migrate.discardForUser, {
      userId: A,
      runId: s.runId,
    });
    expect(await as(A).query(api.migrate.unfinishedRun, {})).toBeNull();
  });
});
