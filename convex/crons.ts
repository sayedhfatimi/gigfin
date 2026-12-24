import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Runs inside the self-hosted backend — no external scheduler, works offline.
// Each run pages through due templates and schedules one mutation per template,
// so a bad row or a long catch-up can't fail the run for every user.
crons.daily(
  "materialize recurring expenses",
  { hourUTC: 1, minuteUTC: 0 },
  internal.recurring.materializeDue,
  {},
);

crons.daily(
  "materialize recurring income",
  { hourUTC: 1, minuteUTC: 5 },
  internal.recurringIncome.materializeDue,
  {},
);

export default crons;
