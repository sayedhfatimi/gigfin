import { describe, expect, it, vi } from "vitest";
import {
  canonicalJson,
  chunkHash,
  chunkLedger,
  contentHash,
  MIGRATION_CHUNK_BYTES,
  mapV1,
  migrationChunks,
  payloadHash,
  V1_QUERIES,
  type V1Tables,
  v1Date,
} from "./migrate-v1";

const empty: V1Tables = {
  vehicles: [],
  income: [],
  expenses: [],
  odometers: [],
  charging: [],
};

describe("mapV1", () => {
  it("drops rows whose v1 enum values have no v2 equivalent", () => {
    const out = mapV1({
      ...empty,
      vehicles: [
        { id: 1, label: "Car", vehicle_type: "EV", is_default: 1 },
        { id: 2, label: "Bike", vehicle_type: "BICYCLE", is_default: 0 },
      ],
      expenses: [
        { expense_type: "parking", amount_minor: 200, paid_at: "2026-01-05" },
        { expense_type: "snacks", amount_minor: 200, paid_at: "2026-01-05" },
      ],
      charging: [
        { label: "Home", unit_rate_minor: 25, unit_rate_unit: "kwh" },
        { label: "Odd", unit_rate_minor: 25, unit_rate_unit: "therm" },
      ],
    });
    expect(out.vehicles).toEqual([
      { oldId: "1", label: "Car", vehicleType: "EV", isDefault: true },
    ]);
    expect(out.expenses.map((e) => e.expenseType)).toEqual(["parking"]);
    expect(out.charging.map((c) => c.label)).toEqual(["Home"]);
    expect(out.dropped).toBe(3);
  });

  it("keeps an expense with an unknown unit-rate unit, without the unit", () => {
    const out = mapV1({
      ...empty,
      expenses: [
        {
          expense_type: "fuel_charging",
          amount_minor: 900,
          paid_at: "2026-01-05",
          unit_rate_minor: 25,
          unit_rate_unit: "therm",
        },
      ],
    });
    expect(out.expenses[0]).toMatchObject({
      unitRateMinor: 25,
      unitRateUnit: undefined,
    });
  });

  it("maps a NULL end reading to an open reading, not 0 (R4-13)", () => {
    const out = mapV1({
      ...empty,
      odometers: [
        { date: "2026-01-07", start_reading: 1000, end_reading: null },
        { date: "2026-01-08", start_reading: 1000, end_reading: 1100 },
      ],
    });
    expect(out.odometers[0].endReading).toBeUndefined();
    expect(out.odometers[1].endReading).toBe(1100);
  });

  it("converts v1 income floats to minor units and remaps vehicle ids as strings", () => {
    const out = mapV1({
      ...empty,
      income: [{ platform: "Uber", amount: 12.345, date: "2026-01-10" }],
      expenses: [
        {
          expense_type: "parking",
          amount_minor: 200,
          paid_at: "2026-01-05",
          vehicle_profile_id: 7,
        },
      ],
    });
    expect(out.income[0].amountMinor).toBe(1235);
    expect(out.expenses[0].oldVehicleId).toBe("7");
  });
});

describe("v1Date", () => {
  it("keeps the date part of ISO dates and datetimes", () => {
    expect(v1Date("2026-01-05")).toBe("2026-01-05");
    expect(v1Date("2026-01-05T10:00:00.000Z")).toBe("2026-01-05");
    expect(v1Date("2026-01-05 10:00:00")).toBe("2026-01-05");
  });
  it("reads numbers as Unix timestamps in seconds or milliseconds", () => {
    expect(v1Date(1767571200)).toBe("2026-01-05");
    expect(v1Date(1767571200000)).toBe("2026-01-05");
  });
  it("passes anything else through for the server to refuse", () => {
    expect(v1Date("05/01/2026")).toBe("05/01/2026");
    expect(v1Date(null)).toBe("");
  });
});

describe("chunkLedger", () => {
  const income = Array.from({ length: 5 }, (_, i) => ({
    platform: "Uber",
    amountMinor: i,
    date: "2026-01-01",
  }));
  const odometers = [{ date: "2026-01-01", startReading: 1 }];

  it("splits by row count across tables, keeping every row once", () => {
    const chunks = chunkLedger(
      { income, expenses: [], odometers },
      {
        maxRows: 2,
      },
    );
    expect(chunks.map((c) => c.income.length + c.odometers.length)).toEqual([
      2, 2, 2,
    ]);
    expect(chunks.flatMap((c) => c.income)).toEqual(income);
    expect(chunks.at(-1)?.odometers).toEqual(odometers);
  });

  it("splits by JSON size", () => {
    const size = JSON.stringify(income[0]).length + 1;
    const chunks = chunkLedger(
      { income, expenses: [], odometers: [] },
      { maxBytes: size * 2 },
    );
    expect(chunks).toHaveLength(3);
  });

  it("returns no chunks for an empty ledger", () => {
    expect(chunkLedger({ income: [], expenses: [], odometers: [] })).toEqual(
      [],
    );
  });
});

describe("mapV1 non-numeric values", () => {
  it("drops and counts rows whose numbers don't parse, instead of sending NaN", () => {
    const out = mapV1({
      ...empty,
      income: [
        { platform: "Uber", amount: "abc", date: "2026-01-10" },
        { platform: "Uber", amount: 10, date: "2026-01-10" },
      ],
      expenses: [
        { expense_type: "parking", amount_minor: "abc", paid_at: "2026-01-05" },
        { expense_type: "parking", amount_minor: 200, paid_at: "2026-01-05" },
      ],
      odometers: [
        { date: "2026-01-07", start_reading: "x", end_reading: 10 },
        { date: "2026-01-07", start_reading: 1, end_reading: "y" },
        { date: "2026-01-07", start_reading: 1, end_reading: 2 },
      ],
      charging: [
        { label: "Home", unit_rate_minor: "z", unit_rate_unit: "kwh" },
      ],
    });
    expect(out.income).toHaveLength(1);
    expect(out.expenses).toHaveLength(1);
    expect(out.odometers).toHaveLength(1);
    expect(out.charging).toHaveLength(0);
    expect(out.dropped).toBe(5);
    const json = JSON.stringify(out);
    expect(json).not.toContain("null");
  });

  it("drops an expense with an unparseable unit rate only of that rate", () => {
    const out = mapV1({
      ...empty,
      expenses: [
        {
          expense_type: "fuel_charging",
          amount_minor: 900,
          paid_at: "2026-01-05",
          unit_rate_minor: "n/a",
          unit_rate_unit: "kwh",
        },
      ],
    });
    expect(out.expenses[0].unitRateMinor).toBeUndefined();
    expect(out.dropped).toBe(0);
  });
});

describe("chunkLedger byte budget", () => {
  const utf8 = (v: unknown) =>
    new TextEncoder().encode(JSON.stringify(v)).length;

  it("budgets UTF-8 bytes, so Arabic and CJK notes stay under the limit", () => {
    const expenses = Array.from({ length: 40 }, (_, i) => ({
      expenseType: "parking" as const,
      amountMinor: i,
      date: "2026-01-01",
      notes: i % 2 ? "ملاحظة".repeat(80) : "領収書".repeat(80),
    }));
    const maxBytes = 10_000;
    const chunks = chunkLedger(
      { income: [], expenses, odometers: [] },
      { maxBytes },
    );
    expect(chunks.flatMap((c) => c.expenses)).toHaveLength(40);
    for (const c of chunks) {
      const bytes = c.expenses.reduce((n, r) => n + utf8(r) + 1, 0);
      expect(bytes).toBeLessThanOrEqual(maxBytes);
    }
  });
});

describe("content hashes", () => {
  it("canonical JSON ignores key order and undefined fields", () => {
    expect(canonicalJson({ b: 1, a: [{ d: undefined, c: "x" }] })).toBe(
      '{"a":[{"c":"x"}],"b":1}',
    );
  });

  it("hashes equal data equally and different data differently", async () => {
    const a = await chunkHash({
      income: [{ platform: "Uber", amountMinor: 1, date: "2026-01-01" }],
      expenses: [],
      odometers: [],
    });
    const b = await chunkHash({
      odometers: [],
      expenses: [],
      income: [{ date: "2026-01-01", amountMinor: 1, platform: "Uber" }],
    });
    const c = await chunkHash({
      income: [{ platform: "Uber", amountMinor: 2, date: "2026-01-01" }],
      expenses: [],
      odometers: [],
    });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("every v1 query has a fixed row order", () => {
    for (const sql of Object.values(V1_QUERIES)) {
      expect(sql).toMatch(/ORDER BY rowid$/);
    }
  });
});

// Recorded from the Web Crypto implementation (before @noble/hashes): the
// hashes runs already store must not change.
const VECTOR_CHUNK = {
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
const VECTOR_PAYLOAD = {
  vehicles: [
    { oldId: "1", label: "Car", vehicleType: "EV" as const, isDefault: true },
  ],
  charging: [
    { label: "Home", unitRateMinor: 25, unitRateUnit: "kwh" as const },
  ],
  ...VECTOR_CHUNK,
  dropped: 2,
};
const HASH_VECTORS = {
  empty: "12ae32cb1ec02d01eda3581b127c1fee3b0dc53572ed6baf239721a03d82e126",
  abc: "6cc43f858fbb763301637b5af970e2a46b46f461f27e5a0f41e009c59b827b25",
  chunk: "2b6d3a3e885bf0e68bebb4cba60d1cad376fadceaaaf697cc9df8dfa1da37596",
  payload: "6b89e6eb5d56030190fbed1d59b1241e731a401ba9ae3cdcb0ce63e5f6f5d18c",
};

describe("content hash vectors", () => {
  async function all() {
    return {
      empty: await contentHash(""),
      abc: await contentHash("abc"),
      chunk: await chunkHash(VECTOR_CHUNK),
      payload: await payloadHash(VECTOR_PAYLOAD),
    };
  }

  it("match the hashes stored by earlier runs", async () => {
    expect(await all()).toEqual(HASH_VECTORS);
  });

  it("work without Web Crypto (plain-HTTP LAN installs)", async () => {
    // Browsers expose crypto.subtle only on HTTPS or localhost.
    vi.stubGlobal("crypto", {});
    try {
      expect(await all()).toEqual(HASH_VECTORS);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("migrationChunks (the one chunker both tools use)", () => {
  it("cuts at 1,000 rows", () => {
    const income = Array.from({ length: 2500 }, (_, i) => ({
      platform: "Uber",
      amountMinor: i,
      date: "2026-01-10",
    }));
    const parts = migrationChunks({ income, expenses: [], odometers: [] });
    expect(parts.map((p) => p.income.length)).toEqual([1000, 1000, 500]);
  });

  it("cuts at 96,000 UTF-8 bytes of rows", () => {
    const expenses = Array.from({ length: 300 }, (_, i) => ({
      expenseType: "parking" as const,
      amountMinor: i,
      date: "2026-01-01",
      notes: "領".repeat(300), // ~900 bytes a row
    }));
    const parts = migrationChunks({ income: [], expenses, odometers: [] });
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) {
      const bytes = p.expenses.reduce(
        (n, r) => n + new TextEncoder().encode(JSON.stringify(r)).length + 1,
        0,
      );
      expect(bytes).toBeLessThanOrEqual(MIGRATION_CHUNK_BYTES);
    }
  });
});
