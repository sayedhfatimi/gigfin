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

  it("applies the server's limits too, so the server has nothing to skip", () => {
    // Shift notes are at most 500 characters (after trimming), platforms 80.
    const shifts = buildShiftRows(
      [
        `2026-01-01,540,600,,${"n".repeat(501)}`,
        `2026-01-02,540,600,,  ${"n".repeat(500)}  `,
        `2026-01-03,540,600,${"p".repeat(81)},`,
      ].join("\n"),
    );
    expect(shifts.skipped).toEqual([1, 3]);
    expect(shifts.rows).toHaveLength(1);
    // Amounts above Number.MAX_SAFE_INTEGER minor units are refused.
    expect(
      buildIncomeRows("2026-01-01,Uber,99999999999999999999\n").skipped,
    ).toEqual([1]);
    expect(
      buildExpenseRows("2026-01-01,parking,99999999999999999999\n").skipped,
    ).toEqual([1]);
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
      serverSkipped: 0,
      failedAt: undefined,
      error: undefined,
    });
  });

  it("accepts a plain count: rows not inserted count as skipped by the server", async () => {
    const out = await importInChunks(
      [1, 2, 3],
      async (chunk) => chunk.length - 1,
    );
    expect(out).toMatchObject({ inserted: 2, serverSkipped: 1 });
  });

  it("accepts { inserted, skipped } from the server", async () => {
    const rows = Array.from({ length: 1_500 }, (_, i) => i);
    const out = await importInChunks(rows, async (chunk) => ({
      inserted: chunk.length - 2,
      skipped: 2,
    }));
    expect(out).toMatchObject({ inserted: 1496, serverSkipped: 4 });
  });

  it("stops at the first failing chunk and says where", async () => {
    const rows = Array.from({ length: 2_500 }, (_, i) => i);
    const boom = new Error("limit");
    const out = await importInChunks(rows, async (chunk) => {
      if (chunk[0] === 1000) throw boom;
      return { inserted: chunk.length - 1, skipped: 1 };
    });
    expect(out).toEqual({
      inserted: 999,
      serverSkipped: 1,
      failedAt: 1000,
      error: boom,
    });
  });
});

describe("importSummary (R4-08)", () => {
  it("reports imported and skipped rows with line numbers", () => {
    expect(
      importSummary({
        noun: "income",
        inserted: 97,
        serverSkipped: 0,
        skippedLines: [4, 17, 52],
      }),
    ).toEqual({
      ok: true,
      message:
        "Imported 97 income rows. Skipped 3 rows that weren't valid (lines 4, 17, 52).",
    });
  });

  it("reports rows the server skipped, explaining the one-open rule for shifts and trips", () => {
    expect(
      importSummary({
        noun: "shift",
        inserted: 8,
        serverSkipped: 2,
        skippedLines: [],
      }).message,
    ).toBe(
      "Imported 8 shift rows. The server skipped 2 rows (for example, only one shift can be open at a time).",
    );
    expect(
      importSummary({
        noun: "mileage",
        inserted: 4,
        serverSkipped: 1,
        skippedLines: [],
      }).message,
    ).toBe(
      "Imported 4 mileage rows. The server skipped 1 row (for example, only one trip can be open at a time).",
    );
    expect(
      importSummary({
        noun: "income",
        inserted: 4,
        serverSkipped: 1,
        skippedLines: [],
      }).message,
    ).toBe("Imported 4 income rows. The server skipped 1 row.");
  });

  it("on failure, says what was already imported and where to resume", () => {
    expect(
      importSummary({
        noun: "shift",
        inserted: 1000,
        serverSkipped: 0,
        skippedLines: [],
        failure: { message: "Too many rows", line: 1002 },
      }),
    ).toEqual({
      ok: false,
      message:
        "Import stopped at line 1002: Too many rows. The 1000 shift rows before line 1002 were already imported; to avoid duplicates, re-import only the rows from line 1002 on.",
    });
  });

  it("doesn't double the server's punctuation", () => {
    const msg = importSummary({
      noun: "income",
      inserted: 1,
      serverSkipped: 0,
      skippedLines: [],
      failure: { message: "Too many rows.", line: 5 },
    }).message;
    expect(msg).toContain("line 5: Too many rows. The 1 income row before");
    expect(msg).not.toContain("..");
  });

  it("on a failure with nothing imported yet, just says where it stopped", () => {
    expect(
      importSummary({
        noun: "income",
        inserted: 0,
        serverSkipped: 0,
        skippedLines: [],
        failure: { message: "Server error!", line: 2 },
      }).message,
    ).toBe("Import stopped at line 2: Server error! Nothing was imported.");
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
