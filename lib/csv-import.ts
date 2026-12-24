import { EXPENSE_TYPES } from "@/convex/lib/constants";
import { parseNonNegativeAmount } from "./expense-input";
import { parseOdometerReading } from "./odometer-input";
import { incomeSchema } from "./schemas/income";

// CSV import for Settings → Data: parse a file into rows the import mutations
// accept, remembering which lines were skipped (R4-08), and send them in
// bounded, sequential chunks so a large file isn't one oversized mutation
// (R1-12).

export type CSVRecord = { line: number; cells: string[] };

// RFC 4180-ish parser (quoted fields, doubled quotes, CRLF) that keeps the
// 1-based line each record starts on. Blank records are dropped.
export function parseCSVRecords(text: string): CSVRecord[] {
  const records: CSVRecord[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let startLine = 1;

  const endRecord = () => {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) {
      records.push({ line: startLine, cells: row });
    }
    row = [];
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      endRecord();
      line++;
      startLine = line;
    } else if (c !== "\r") {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) endRecord();
  return records;
}

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

// A real calendar date in YYYY-MM-DD ("2026-13-45" is not).
export function isISODate(s: string): boolean {
  if (!DATE_SHAPE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export type Built<T> = {
  rows: T[];
  // The CSV line each row came from, parallel to `rows`.
  lines: number[];
  // Lines that held data but weren't valid, so weren't imported.
  skipped: number[];
};

function build<T>(
  text: string,
  toRow: (cells: string[]) => T | null,
): Built<T> {
  const out: Built<T> = { rows: [], lines: [], skipped: [] };
  parseCSVRecords(text).forEach(({ line, cells }, index) => {
    const first = (cells[0] ?? "").trim();
    // A first row that doesn't start with a date is the header.
    if (index === 0 && !DATE_SHAPE.test(first)) return;
    const row = isISODate(first) ? toRow(cells.map((c) => c.trim())) : null;
    if (row === null) {
      out.skipped.push(line);
    } else {
      out.rows.push(row);
      out.lines.push(line);
    }
  });
  return out;
}

const optional = (s: string | undefined) => (s ? s : undefined);

export function buildIncomeRows(text: string) {
  return build(text, ([date, platform = "", amount = ""]) => {
    const parsed = parseNonNegativeAmount(amount);
    if (!parsed.ok) return null;
    const row = incomeSchema.safeParse({
      date,
      platform,
      amountMinor: parsed.minor,
    });
    return row.success
      ? {
          date: row.data.date,
          platform: row.data.platform,
          amountMinor: row.data.amountMinor,
        }
      : null;
  });
}

type ExpenseType = (typeof EXPENSE_TYPES)[number];
const EXPENSE_SET = new Set<string>(EXPENSE_TYPES);

export function buildExpenseRows(text: string) {
  return build(text, ([date, type = "", amount = "", notes]) => {
    if (!EXPENSE_SET.has(type)) return null;
    const parsed = parseNonNegativeAmount(amount);
    if (!parsed.ok) return null;
    return {
      date,
      expenseType: type as ExpenseType,
      amountMinor: parsed.minor,
      notes: optional(notes),
    };
  });
}

export function buildMileageRows(text: string) {
  return build(text, ([date, start = "", end = "", notes]) => {
    const startReading = parseOdometerReading(start);
    if (startReading === null) return null;
    let endReading: number | undefined;
    if (end !== "") {
      const parsed = parseOdometerReading(end);
      if (parsed === null || parsed < startReading) return null;
      endReading = parsed;
    }
    return { date, startReading, endReading, notes: optional(notes) };
  });
}

const minuteOfDay = (s: string): number | null => {
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n <= 1439 ? n : null;
};

export function buildShiftRows(text: string) {
  return build(text, ([date, start = "", end = "", platform, notes]) => {
    const startMinutes = minuteOfDay(start);
    if (startMinutes === null) return null;
    let endMinutes: number | undefined;
    if (end !== "") {
      const parsed = minuteOfDay(end);
      if (parsed === null) return null;
      endMinutes = parsed;
    }
    if (platform && platform.length > 80) return null;
    return {
      date,
      startMinutes,
      endMinutes,
      platform: optional(platform),
      notes: optional(notes),
    };
  });
}

// At most this many rows per import mutation call (R1-12).
export const IMPORT_CHUNK_SIZE = 1000;

export type ChunkedResult = {
  inserted: number;
  // Index (into `rows`) of the first row of the chunk that failed.
  failedAt: number | undefined;
  error: unknown;
};

// Send rows in sequential chunks; stop at the first failure. Chunks already
// sent stay imported.
export async function importInChunks<T>(
  rows: readonly T[],
  send: (chunk: T[]) => Promise<number>,
  size = IMPORT_CHUNK_SIZE,
): Promise<ChunkedResult> {
  let inserted = 0;
  for (let start = 0; start < rows.length; start += size) {
    try {
      inserted += await send(rows.slice(start, start + size));
    } catch (error) {
      return { inserted, failedAt: start, error };
    }
  }
  return { inserted, failedAt: undefined, error: undefined };
}

export function formatLineList(lines: readonly number[], max = 10): string {
  const shown = lines.slice(0, max).join(", ");
  return lines.length > max ? `${shown} and ${lines.length - max} more` : shown;
}

const rowsWord = (n: number) => (n === 1 ? "row" : "rows");

export function importSummary({
  noun,
  sent,
  inserted,
  skippedLines,
  failure,
}: {
  noun: string;
  sent: number;
  inserted: number;
  skippedLines: readonly number[];
  failure?: { message: string; line: number };
}): { ok: boolean; message: string } {
  const parts: string[] = [];
  if (failure) {
    parts.push(
      `Import stopped: ${failure.message} ${inserted} ${noun} ${rowsWord(inserted)} ${
        inserted === 1 ? "was" : "were"
      } imported; rows from line ${failure.line} on were not.`,
    );
  } else {
    parts.push(`Imported ${inserted} ${noun} ${rowsWord(inserted)}.`);
    const declined = sent - inserted;
    if (declined > 0) {
      parts.push(
        `${declined} ${rowsWord(declined)} ${
          declined === 1 ? "was" : "were"
        } declined by the server.`,
      );
    }
  }
  if (skippedLines.length > 0) {
    parts.push(
      `Skipped ${skippedLines.length} ${rowsWord(skippedLines.length)} that weren't valid (${
        skippedLines.length === 1 ? "line" : "lines"
      } ${formatLineList(skippedLines)}).`,
    );
  }
  return { ok: !failure, message: parts.join(" ") };
}
