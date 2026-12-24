import { describe, expect, it } from "vitest";
import {
  buildExpenseRows,
  buildIncomeRows,
  buildMileageRows,
  buildShiftRows,
  formatLineList,
  IMPORT_CHUNK_SIZE,
  importInChunks,
  importSummary,
  parseCSVRecords,
} from "./csv-import";

describe("parseCSVRecords", () => {
  it("keeps each record's line number, skipping blank lines", () => {
    const text = 'date,amount\n\n2026-01-01,"a\nb"\r\n2026-01-02,3\n';
    expect(parseCSVRecords(text)).toEqual([
      { line: 1, cells: ["date", "amount"] },
      { line: 3, cells: ["2026-01-01", "a\nb"] },
      { line: 5, cells: ["2026-01-02", "3"] },
    ]);
  });
});

describe("row builders report skipped lines (R4-08)", () => {
  it("income: skips bad dates, platforms and amounts, ignoring the header", () => {
    const out = buildIncomeRows(
      [
        "date,platform,amount",
        "2026-01-01,Uber,12.50",
        "2026-13-45,Uber,10",
        "2026-01-02,,10",
        "2026-01-03,Deliveroo,abc",
        "2026-01-04,Bolt,-5",
        `2026-01-05,${"x".repeat(81)},5`,
        "2026-01-06,Bolt,7",
      ].join("\n"),
    );
    expect(out.rows).toEqual([
      { date: "2026-01-01", platform: "Uber", amountMinor: 1250 },
      { date: "2026-01-06", platform: "Bolt", amountMinor: 700 },
    ]);
    expect(out.lines).toEqual([2, 8]);
    expect(out.skipped).toEqual([3, 4, 5, 6, 7]);
  });

  it("expenses: unknown types and negative amounts are skipped", () => {
    const out = buildExpenseRows(
      [
        "2026-01-01,fuel_charging,40,Shell",
        "2026-01-02,snacks,4",
        "2026-01-03,parking,-2",
        "2026-01-04,parking,2",
      ].join("\n"),
    );
    expect(out.rows).toEqual([
      {
        date: "2026-01-01",
        expenseType: "fuel_charging",
        amountMinor: 4000,
        notes: "Shell",
      },
      {
        date: "2026-01-04",
        expenseType: "parking",
        amountMinor: 200,
        notes: undefined,
      },
    ]);
    expect(out.skipped).toEqual([2, 3]);
  });

  it("mileage: grouped readings parse; end below start is skipped", () => {
    const out = buildMileageRows(
      [
        "date,start,end,notes",
        '2026-01-01,"45,231","45,290",',
        "2026-01-02,45290,45000,",
        "2026-01-03,45300,,open",
        "2026-01-04,abc,5,",
      ].join("\n"),
    );
    expect(out.rows).toEqual([
      {
        date: "2026-01-01",
        startReading: 45231,
        endReading: 45290,
        notes: undefined,
      },
      {
        date: "2026-01-03",
        startReading: 45300,
        endReading: undefined,
        notes: "open",
      },
    ]);
    expect(out.skipped).toEqual([3, 5]);
  });

  it("shifts: minutes must be whole and within a day", () => {
    const out = buildShiftRows(
      [
        "date,start_min,end_min,platform,notes",
        "2026-01-01,540,1020,Uber,",
        "2026-01-02,1320,90,,overnight",
        "2026-01-03,1500,10,,",
        "2026-01-04,9.5,10,,",
        "2026-01-05,600,,,",
      ].join("\n"),
    );
    expect(out.rows.map((r) => r.date)).toEqual([
      "2026-01-01",
      "2026-01-02",
      "2026-01-05",
    ]);
    expect(out.rows[2].endMinutes).toBeUndefined();
    expect(out.skipped).toEqual([4, 5]);
  });

  it("a first row that isn't data is a header, not a skipped row", () => {
    expect(buildIncomeRows("Date,Platform,Amount\n").skipped).toEqual([]);
    expect(buildIncomeRows("2026-01-01,Uber,x\n").skipped).toEqual([1]);
  });
});

describe("importInChunks (R1-12)", () => {
  it("sends sequential chunks of at most 1,000 rows", async () => {
    const rows = Array.from({ length: 2_500 }, (_, i) => i);
    const sizes: number[] = [];
    let inFlight = 0;
    const out = await importInChunks(rows, async (chunk) => {
      inFlight++;
      expect(inFlight).toBe(1);
      sizes.push(chunk.length);
      await Promise.resolve();
      inFlight--;
      return chunk.length;
    });
    expect(IMPORT_CHUNK_SIZE).toBe(1000);
    expect(sizes).toEqual([1000, 1000, 500]);
    expect(out).toEqual({
      inserted: 2500,
      failedAt: undefined,
      error: undefined,
    });
  });

  it("stops at the first failing chunk and says where", async () => {
    const rows = Array.from({ length: 2_500 }, (_, i) => i);
    const boom = new Error("limit");
    const out = await importInChunks(rows, async (chunk) => {
      if (chunk[0] === 1000) throw boom;
      return chunk.length - 1; // the server skipped one row
    });
    expect(out).toEqual({ inserted: 999, failedAt: 1000, error: boom });
  });
});

describe("importSummary (R4-08)", () => {
  it("reports imported and skipped rows with line numbers", () => {
    expect(
      importSummary({
        noun: "income",
        sent: 97,
        inserted: 97,
        skippedLines: [4, 17, 52],
      }),
    ).toEqual({
      ok: true,
      message:
        "Imported 97 income rows. Skipped 3 rows that weren't valid (lines 4, 17, 52).",
    });
  });

  it("mentions rows the server declined", () => {
    expect(
      importSummary({
        noun: "mileage",
        sent: 10,
        inserted: 8,
        skippedLines: [],
      }).message,
    ).toBe("Imported 8 mileage rows. 2 rows were declined by the server.");
  });

  it("on failure, shows the server's message and what was kept", () => {
    expect(
      importSummary({
        noun: "shift",
        sent: 2500,
        inserted: 1000,
        skippedLines: [],
        failure: { message: "Too many open shifts.", line: 1002 },
      }),
    ).toEqual({
      ok: false,
      message:
        "Import stopped: Too many open shifts. 1000 shift rows were imported; rows from line 1002 on were not.",
    });
  });
});

describe("formatLineList", () => {
  it("truncates long lists", () => {
    expect(formatLineList([1, 2, 3])).toBe("1, 2, 3");
    expect(formatLineList(Array.from({ length: 14 }, (_, i) => i + 1))).toBe(
      "1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 4 more",
    );
  });
});
