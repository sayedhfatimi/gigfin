import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatDuration } from "./format";
import {
  isOpenReading,
  isOpenShift,
  shiftElapsedMinutes,
  shiftEndMode,
} from "./live-entries";

// Local wall-clock instants, so the tests read the same in any TZ.
const at = (y: number, m: number, d: number, h: number, min = 0) =>
  new Date(y, m - 1, d, h, min);

describe("open entries (R3-04)", () => {
  it("a shift without an end, or a reading without an end, is open", () => {
    expect(isOpenShift({ endMinutes: undefined })).toBe(true);
    expect(isOpenShift({ endMinutes: 0 })).toBe(false);
    expect(isOpenReading({ endReading: undefined })).toBe(true);
    expect(isOpenReading({ endReading: 0 })).toBe(false);
  });
});

describe("shiftElapsedMinutes (R3-05)", () => {
  it("counts from the shift's own date, so an overnight shift keeps counting", () => {
    const shift = { date: "2026-12-23", startMinutes: 22 * 60 };
    // 00:30 the next day: the old same-day maths showed "0m elapsed".
    expect(shiftElapsedMinutes(shift, at(2026, 12, 24, 0, 30))).toBe(150);
  });

  it("owner's report: a shift started 22:00 reads 3h 30m at 01:30 next day, not 0", () => {
    const shift = { date: "2026-12-23", startMinutes: 22 * 60 };
    const now = at(2026, 12, 24, 1, 30);
    // The card's old maths: local minutes now minus start minutes, floored at 0.
    const oldElapsed = Math.max(
      0,
      now.getHours() * 60 + now.getMinutes() - shift.startMinutes,
    );
    expect(formatDuration(oldElapsed)).toBe("0m");
    expect(formatDuration(shiftElapsedMinutes(shift, now))).toBe("3h 30m");
    // ...and it can still be ended at "now" (stored as 22:00 -> 01:30).
    expect(shiftEndMode(shift, now)).toBe("now");
  });

  it("is plain minutes since the start on the same day", () => {
    const shift = { date: "2026-12-24", startMinutes: 9 * 60 };
    expect(shiftElapsedMinutes(shift, at(2026, 12, 24, 10, 15))).toBe(75);
  });

  it("never goes negative", () => {
    const shift = { date: "2026-12-25", startMinutes: 9 * 60 };
    expect(shiftElapsedMinutes(shift, at(2026, 12, 24, 10))).toBe(0);
  });
});

describe("shiftEndMode (R3-05)", () => {
  it("ends at now for a shift from today", () => {
    const shift = { date: "2026-12-24", startMinutes: 9 * 60 };
    expect(shiftEndMode(shift, at(2026, 12, 24, 17))).toBe("now");
  });

  it("ends at now for an overnight shift from yesterday under a day long", () => {
    const shift = { date: "2026-12-23", startMinutes: 22 * 60 };
    expect(shiftEndMode(shift, at(2026, 12, 24, 3))).toBe("now");
  });

  it("asks for the end time when the shift isn't from today or yesterday", () => {
    // Forgotten for two days: ending at "now" would store a wrapped duration.
    const shift = { date: "2026-12-22", startMinutes: 9 * 60 };
    expect(shiftEndMode(shift, at(2026, 12, 24, 8))).toBe("ask");
  });

  it("asks when a shift from yesterday has run a full day or more", () => {
    // 09:00 yesterday to 10:00 today would be stored as 1 hour.
    const shift = { date: "2026-12-23", startMinutes: 9 * 60 };
    expect(shiftEndMode(shift, at(2026, 12, 24, 10))).toBe("ask");
  });

  it("asks for a shift dated in the future", () => {
    const shift = { date: "2026-12-25", startMinutes: 9 * 60 };
    expect(shiftEndMode(shift, at(2026, 12, 24, 10))).toBe("ask");
  });
});

describe("across a DST change, the card shows what will be logged (R3-05)", () => {
  // The backend stores wall-clock end minutes and wraps past midnight, so the
  // logged duration is wall-clock time, not real elapsed time.
  const original = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Europe/London";
  });
  afterAll(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it("clocks forward: 00:30 to 03:30 is logged as 3h (2h real)", () => {
    const shift = { date: "2026-03-29", startMinutes: 30 };
    const now = at(2026, 3, 29, 3, 30);
    expect(shiftElapsedMinutes(shift, now)).toBe(180);
  });

  it("clocks back: 00:30 to 03:30 is logged as 3h (4h real)", () => {
    const shift = { date: "2026-10-25", startMinutes: 30 };
    const now = at(2026, 10, 25, 3, 30);
    expect(shiftElapsedMinutes(shift, now)).toBe(180);
  });

  it("asks for the end time once the wall clock has passed 24 h", () => {
    // 01:30 Sat to 02:10 Sun is 23h40 real, but 24h40 on the wall clock: the
    // backend would store 40 minutes, so ending at now isn't offered.
    const shift = { date: "2026-03-28", startMinutes: 90 };
    expect(shiftEndMode(shift, at(2026, 3, 29, 2, 10))).toBe("ask");
    expect(shiftEndMode(shift, at(2026, 3, 29, 0, 50))).toBe("now");
  });

  it("keeps the owner's overnight case at 3h 30m", () => {
    const shift = { date: "2026-12-23", startMinutes: 22 * 60 };
    expect(
      formatDuration(shiftElapsedMinutes(shift, at(2026, 12, 24, 1, 30))),
    ).toBe("3h 30m");
  });
});
