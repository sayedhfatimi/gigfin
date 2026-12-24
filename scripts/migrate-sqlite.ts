/**
 * One-time SQLite → Convex migration for an existing GigFin (v1) instance.
 * Operator alternative to Settings → Data → "Migrate from GigFin v1".
 *
 * Usage:
 *   1. Sign up in the new app. The import goes into the account you name by
 *      its sign-in email (or by its user id, if you have it).
 *   2. Run, with the deployment's admin credentials (CONVEX_SELF_HOSTED_URL and
 *      CONVEX_SELF_HOSTED_ADMIN_KEY, e.g. from .env.local):
 *        SQLITE_PATH=~/db.sqlite \
 *        MIGRATION_EMAIL=you@example.com \
 *        bun scripts/migrate-sqlite.ts
 *      or MIGRATION_USER_ID=<user id> instead of MIGRATION_EMAIL.
 *   3. If the account already has income, expenses, mileage or shifts, the
 *      import stops rather than duplicating them; set MIGRATION_CONFIRM=1 to
 *      import anyway.
 *   4. If a chunk fails part-way, the script prints a resume command: the same
 *      command with MIGRATION_RUN_ID=<run id>. It re-sends every chunk of that
 *      run; chunks already imported are skipped, so nothing is duplicated.
 *
 * It calls the internal mutations migrate:startForUser (vehicles and charging
 * vendors) and then migrate:importForUser once per chunk of ledger rows, each
 * small enough for one command-line argument and one Convex transaction. No
 * shared secret: internal functions only run with the admin key.
 */
import { Database } from "bun:sqlite";
import {
  chunkLedger,
  mapV1,
  V1_QUERIES,
  type V1Row,
  type V1Tables,
} from "../lib/migrate-v1";

// Each chunk travels as one argv string; Linux caps a single argument at
// 128 KiB, so stay well under it.
const MAX_CHUNK_BYTES = 96_000;
const MAX_CHUNK_ROWS = 1000;

const dbPath = process.env.SQLITE_PATH ?? `${process.env.HOME}/db.sqlite`;
const email = process.env.MIGRATION_EMAIL;
const userId = process.env.MIGRATION_USER_ID;
const confirm = process.env.MIGRATION_CONFIRM === "1";
const resumeRunId = process.env.MIGRATION_RUN_ID;

if (!resumeRunId && !email && !userId) {
  throw new Error(
    "Set MIGRATION_EMAIL (the new account's sign-in email) or MIGRATION_USER_ID",
  );
}

// `convex run <fn> <json>` without a shell; returns the function's result.
// `onFail` runs before exiting when the call fails.
function convexRun(fn: string, args: unknown, onFail?: () => void): unknown {
  const json = JSON.stringify(args);
  const proc = Bun.spawnSync(["bunx", "convex", "run", fn, json], {
    stdout: "pipe",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) {
    // convex run has already printed the function's error to stderr.
    console.error(`Stopped: convex run ${fn} failed.`);
    onFail?.();
    process.exit(1);
  }
  const out = proc.stdout.toString().trim();
  return out ? JSON.parse(out) : null;
}

const db = new Database(dbPath, { readonly: true });
const rows = (sql: string): V1Row[] => {
  try {
    return db.query(sql).all() as V1Row[];
  } catch {
    return []; // a v1 database without this table
  }
};
const tables = Object.fromEntries(
  Object.entries(V1_QUERIES).map(([k, sql]) => [k, rows(sql)]),
) as V1Tables;
db.close();

const data = mapV1(tables);
console.log(
  `Read ${data.vehicles.length} vehicles, ${data.income.length} income, ${data.expenses.length} expenses, ${data.odometers.length} odometers, ${data.charging.length} charging vendors` +
    (data.dropped > 0
      ? ` (${data.dropped} rows dropped: unknown v1 types or unreadable numbers).`
      : "."),
);

type Start = {
  runId: string;
  vehicles: number;
  charging: number;
  skipped: number;
};

let start: Start;
if (resumeRunId) {
  console.log(`Resuming migration run ${resumeRunId}…`);
  start = { runId: resumeRunId, vehicles: 0, charging: 0, skipped: 0 };
} else {
  console.log("Importing vehicles and charging vendors…");
  start = convexRun("migrate:startForUser", {
    ...(email ? { email } : { userId }),
    vehicles: data.vehicles,
    charging: data.charging,
    confirm,
  }) as Start;
}

const chunks = chunkLedger(data, {
  maxRows: MAX_CHUNK_ROWS,
  maxBytes: MAX_CHUNK_BYTES,
});
const total = { income: 0, expenses: 0, odometers: 0 };
let skipped = start.skipped + data.dropped;
for (const [index, chunk] of chunks.entries()) {
  console.log(`Importing ledger chunk ${index + 1} of ${chunks.length}…`);
  const res = convexRun(
    "migrate:importForUser",
    { runId: start.runId, index, ...chunk },
    () => {
      console.error(
        `Imported ${index} of ${chunks.length} chunks so far (${total.income} income, ${total.expenses} expenses, ${total.odometers} odometers).`,
      );
      console.error(
        `To resume without duplicating, run the same command with MIGRATION_RUN_ID=${start.runId}`,
      );
    },
  ) as typeof total & { skipped: number; alreadyImported: boolean };
  total.income += res.income;
  total.expenses += res.expenses;
  total.odometers += res.odometers;
  skipped += res.skipped;
}

console.log(
  `Done: ${total.income} income, ${total.expenses} expenses, ${total.odometers} odometers` +
    (resumeRunId
      ? ""
      : `, ${start.vehicles} vehicles, ${start.charging} charging vendors`) +
    (skipped > 0 ? `; skipped ${skipped} invalid rows.` : "."),
);
