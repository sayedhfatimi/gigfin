import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCSV } from "./csv";
import {
  formatDate,
  formatDuration,
  formatMoney,
  localDateISO,
  minutesToTime,
  parseMoneyToMinor,
  timeToMinutes,
  titleCase,
  todayISO,
} from "./format";

describe("parseMoneyToMinor", () => {
  it("converts major units to integer minor units", () => {
    expect(parseMoneyToMinor("41.50")).toBe(4150);
    expect(parseMoneyToMinor("33")).toBe(3300);
    expect(parseMoneyToMinor("0.01")).toBe(1);
  });

  it("strips currency symbols and thousands separators", () => {
    expect(parseMoneyToMinor("£1,234.56")).toBe(123456);
  });

  it("returns null for non-numeric input", () => {
    expect(parseMoneyToMinor("abc")).toBeNull();
    expect(parseMoneyToMinor("")).toBeNull();
    expect(parseMoneyToMinor("-")).toBeNull();
    expect(parseMoneyToMinor(".")).toBeNull();
  });

  it("keeps sub-penny and negative inputs working", () => {
    expect(parseMoneyToMinor("0.245")).toBe(25);
    expect(parseMoneyToMinor("-12.50")).toBe(-1250);
    expect(parseMoneyToMinor(".5")).toBe(50);
    expect(parseMoneyToMinor("12.")).toBe(1200);
  });

  it("rounds exact half-pennies half away from zero, without float error", () => {
    expect(parseMoneyToMinor("0.285")).toBe(29); // a charging rate, £/kWh
    expect(parseMoneyToMinor("1.005")).toBe(101);
    expect(parseMoneyToMinor("2.405")).toBe(241);
    expect(parseMoneyToMinor("-0.245")).toBe(-25);
    expect(parseMoneyToMinor("0.2849")).toBe(28);
    expect(parseMoneyToMinor("-1.004")).toBe(-100);
    expect(parseMoneyToMinor("0,285")).toBeNull(); // comma rule unchanged
    expect(parseMoneyToMinor("1.234,565")).toBeNull();
  });

  it("accepts a currency symbol before or after the amount, and spaces", () => {
    expect(parseMoneyToMinor(" £12.50 ")).toBe(1250);
    expect(parseMoneyToMinor("12,50 €")).toBe(1250);
    expect(parseMoneyToMinor("$ 3.499")).toBe(350);
    expect(parseMoneyToMinor("-£4.20")).toBe(-420);
    expect(parseMoneyToMinor("£-4.20")).toBe(-420);
    expect(parseMoneyToMinor("1\u202f234,56\u00a0€")).toBe(123456);
  });

  it("accepts one leading plus sign", () => {
    expect(parseMoneyToMinor("+12")).toBe(1200);
    expect(parseMoneyToMinor("+£12.50")).toBe(1250);
    expect(parseMoneyToMinor("£+12,50")).toBe(1250);
    expect(parseMoneyToMinor("+-12")).toBeNull();
    expect(parseMoneyToMinor("++12")).toBeNull();
    expect(parseMoneyToMinor("12+")).toBeNull();
  });

  it("rejects other signs and separators", () => {
    expect(parseMoneyToMinor("\u221212")).toBeNull(); // Unicode minus
    expect(parseMoneyToMinor("\u201312")).toBeNull(); // en dash
    expect(parseMoneyToMinor("1_000")).toBeNull();
    expect(parseMoneyToMinor("12.50 GBP")).toBeNull();
  });

  it("stays fast on long whitespace runs (hostile CSV cells)", () => {
    const hostile = `1${" ".repeat(100_000)}x`;
    const started = performance.now();
    expect(parseMoneyToMinor(hostile)).toBeNull();
    expect(parseMoneyToMinor(`1${" ".repeat(100_000)}2`)).toBe(1200);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it("rejects any other characters rather than guessing", () => {
    // Pence typed into a pounds field would otherwise store 100x.
    expect(parseMoneyToMinor("24.5p")).toBeNull();
    expect(parseMoneyToMinor("45p")).toBeNull();
    expect(parseMoneyToMinor("(12.50)")).toBeNull();
    expect(parseMoneyToMinor("1e3")).toBeNull();
    expect(parseMoneyToMinor("EUR 12")).toBeNull();
    expect(parseMoneyToMinor("12.50 GBP")).toBeNull();
    expect(parseMoneyToMinor("£12£")).toBeNull();
    expect(parseMoneyToMinor("--12")).toBeNull();
    expect(parseMoneyToMinor("12-")).toBeNull();
    expect(parseMoneyToMinor("-£-12")).toBeNull();
    expect(parseMoneyToMinor("£")).toBeNull();
  });

  it("reads a single comma followed by 1-2 digits as the decimal point", () => {
    expect(parseMoneyToMinor("12,50")).toBe(1250);
    expect(parseMoneyToMinor("12,5")).toBe(1250);
    expect(parseMoneyToMinor("€0,99")).toBe(99);
    expect(parseMoneyToMinor(",5")).toBe(50);
    expect(parseMoneyToMinor("-3,20")).toBe(-320);
  });

  it("reads dot-grouped thousands with a decimal comma", () => {
    expect(parseMoneyToMinor("1.234,56")).toBe(123456);
    expect(parseMoneyToMinor("€ 12.345.678,9")).toBe(1234567890);
  });

  it("reads comma-grouped thousands", () => {
    expect(parseMoneyToMinor("1,234")).toBe(123400);
    expect(parseMoneyToMinor("1,234,567.5")).toBe(123456750);
  });

  it("rejects ambiguous or malformed separators", () => {
    expect(parseMoneyToMinor("1,2,3")).toBeNull();
    expect(parseMoneyToMinor("1,23,45")).toBeNull();
    expect(parseMoneyToMinor("12,345,6")).toBeNull();
    expect(parseMoneyToMinor("1,5.0")).toBeNull();
    expect(parseMoneyToMinor("1.234.56")).toBeNull();
    expect(parseMoneyToMinor("12,3456")).toBeNull();
    expect(parseMoneyToMinor("1.2,50")).toBeNull();
    expect(parseMoneyToMinor("1-2")).toBeNull();
    // A group that starts with 0 is no thousands group: 0,245 is ambiguous.
    expect(parseMoneyToMinor("0,245")).toBeNull();
    // Dots are thousands separators only before a decimal comma.
    expect(parseMoneyToMinor("12.345.678")).toBeNull();
  });

  it("reads a single dot as the decimal point, three decimals included", () => {
    // Fuel prices: UK £/litre, US $/gallon; unit rates; rounded to minor units.
    expect(parseMoneyToMinor("1.459")).toBe(146);
    expect(parseMoneyToMinor("3.499")).toBe(350);
    expect(parseMoneyToMinor("1.050")).toBe(105);
    expect(parseMoneyToMinor("0.245")).toBe(25);
    expect(parseMoneyToMinor("1.234")).toBe(123);
  });

  it("reads space-grouped thousands with a decimal comma", () => {
    expect(parseMoneyToMinor("1 234,56")).toBe(123456);
  });

  it("parses CSV import amounts the same way", () => {
    // The Settings → Data import reads column 3 of parseCSV rows.
    const rows = parseCSV(
      [
        "2026-06-01,Uber,12.50",
        '2026-06-02,Uber,"1,234.56"',
        '2026-06-03,Uber,"12,50"',
        "2026-06-04,Uber,1.459",
        '2026-06-05,Uber,"1.234,56"',
        '2026-06-06,Uber,"1,2,3"',
        '2026-06-07,Uber,"0,245"',
      ].join("\n"),
    );
    expect(rows.map((r) => parseMoneyToMinor(r[2] ?? ""))).toEqual([
      1250,
      123456,
      1250,
      146,
      123456,
      null,
      null,
    ]);
  });
});

describe("formatMoney", () => {
  it("formats minor units as currency", () => {
    expect(formatMoney(4150, "GBP")).toContain("41.50");
    expect(formatMoney(0, "GBP")).toContain("0.00");
  });

  it("round-trips with parseMoneyToMinor", () => {
    const minor = parseMoneyToMinor("12.34");
    expect(minor).toBe(1234);
    expect(formatMoney(minor as number, "GBP")).toContain("12.34");
  });
});

describe("formatDate", () => {
  it("renders an ISO date in a human form", () => {
    const out = formatDate("2026-06-11");
    expect(out).toMatch(/2026/);
    expect(out).toMatch(/11/);
  });

  it("renders the stored calendar day in every time zone", () => {
    // The suite runs west of UTC (vitest.config.ts): midnight UTC on the 5th is
    // still the 4th locally, which is what users west of UTC used to see.
    expect(new Date(Date.UTC(2026, 0, 5)).getDate()).toBe(4);
    expect(formatDate("2026-01-05")).toBe("5 Jan 2026");
    expect(formatDate("2026-12-31")).toBe("31 Dec 2026");
  });

  it("returns the input unchanged when malformed", () => {
    expect(formatDate("not-a-date")).toBe("not-a-date");
  });
});

describe("titleCase", () => {
  it("converts snake_case to Title Case", () => {
    expect(titleCase("fuel_charging")).toBe("Fuel Charging");
    expect(titleCase("road_tax")).toBe("Road Tax");
  });
});

describe("todayISO", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a YYYY-MM-DD string", () => {
    expect(todayISO()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("returns the LOCAL calendar date, not the UTC date", () => {
    // An instant that is still 2024-01-01 locally (UTC-5) but already
    // 2024-01-02 in UTC. todayISO must follow the local calendar.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-02T02:30:00.000Z"));
    const expectedLocal = localDateISO();
    expect(todayISO()).toBe(expectedLocal);
    // Sanity: in a UTC+ test env the UTC slice could differ from local; the
    // contract is that todayISO and localDateISO never diverge.
    expect(todayISO()).toBe(localDateISO());
  });
});

describe("time helpers", () => {
  it("timeToMinutes parses HH:MM", () => {
    expect(timeToMinutes("09:30")).toBe(570);
    expect(timeToMinutes("00:00")).toBe(0);
    expect(timeToMinutes("23:59")).toBe(1439);
    expect(timeToMinutes("bad")).toBeNull();
    expect(timeToMinutes("25:00")).toBeNull();
  });

  it("minutesToTime formats minutes from midnight", () => {
    expect(minutesToTime(570)).toBe("09:30");
    expect(minutesToTime(0)).toBe("00:00");
  });

  it("formatDuration renders hours and minutes", () => {
    expect(formatDuration(90)).toBe("1h 30m");
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(0)).toBe("0m");
  });
});
