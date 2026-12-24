import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Run every test in a fixed zone west of UTC, so date code that silently leans
// on the machine being in UTC (CI is) fails here as it would for US users. Set
// before the test workers start, so they inherit it.
process.env.TZ = "America/New_York";

export default defineConfig({
  // Mirror the tsconfig `@/*` → `./*` path alias so tests can import across the
  // app/convex boundary the same way the app does.
  resolve: {
    alias: [
      {
        find: /^@\//,
        replacement: fileURLToPath(new URL("./", import.meta.url)),
      },
    ],
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["node_modules", ".next", "convex/_generated"],
  },
});
