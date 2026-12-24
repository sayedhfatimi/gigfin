import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Runs docker-entrypoint.sh with stub `bunx` and `bun` on PATH that record each
// call (and the CI variable it saw) instead of reaching a backend.

const entrypoint = fileURLToPath(
  new URL("./docker-entrypoint.sh", import.meta.url),
);

let dir: string;
const log = () => join(dir, "calls.log");

function stub(name: string, body: string) {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gigfin-entrypoint-"));
  // `bunx convex env set NAME VALUE` fails when FAIL_ENV_SET names NAME.
  stub(
    "bunx",
    [
      `echo "bunx CI=\${CI:-unset} $*" >> "${log()}"`,
      'if [ "$2" = env ] && [ "$3" = set ] && [ "$4" = "$FAIL_ENV_SET" ]; then',
      '  echo "boom" >&2; exit 1',
      "fi",
    ].join("\n"),
  );
  stub("bun", `echo "bun $*" >> "${log()}"`);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(env: Record<string, string>) {
  // A clean environment (no inherited CI, NODE_ENV, …) so the script alone
  // decides what the CLI sees.
  const cleanEnv: Record<string, string> = {
    PATH: `${dir}:/usr/bin:/bin`,
    CONVEX_SELF_HOSTED_URL: "http://convex:3210",
    CONVEX_SELF_HOSTED_ADMIN_KEY: "gigfin|key",
    BETTER_AUTH_SECRET: "secret",
    SITE_URL: "http://localhost:3000",
    ...env,
  };
  const result = spawnSync("sh", [entrypoint], {
    env: cleanEnv as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  let calls: string[] = [];
  try {
    calls = readFileSync(log(), "utf8").trim().split("\n");
  } catch {}
  return { ...result, calls };
}

describe("docker-entrypoint.sh", () => {
  it.each([
    [undefined, "false"],
    ["", "false"],
    ["false", "false"],
    ["true", "true"],
  ])(
    "pushes GIGFIN_DISABLE_SIGNUP=%j to the backend as %s",
    (value, pushed) => {
      const { status, calls } = run(
        value === undefined ? {} : { GIGFIN_DISABLE_SIGNUP: value },
      );
      expect(status).toBe(0);
      expect(calls).toContain(
        `bunx CI=1 convex env set GIGFIN_DISABLE_SIGNUP ${pushed}`,
      );
      expect(calls.at(-1)).toBe("bun run start");
    },
  );

  it("warns that a value other than true/false leaves sign-up open", () => {
    const { status, calls, stderr } = run({ GIGFIN_DISABLE_SIGNUP: "TRUE" });
    expect(status).toBe(0);
    expect(calls).toContain(
      "bunx CI=1 convex env set GIGFIN_DISABLE_SIGNUP false",
    );
    expect(stderr).toMatch(/GIGFIN_DISABLE_SIGNUP/);
  });

  it("refuses to start when the sign-up lock can't be pushed", () => {
    const { status, calls, stderr } = run({
      GIGFIN_DISABLE_SIGNUP: "true",
      FAIL_ENV_SET: "GIGFIN_DISABLE_SIGNUP",
    });
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/GIGFIN_DISABLE_SIGNUP/);
    expect(calls).not.toContain("bun run start");
  });

  it("runs every Convex CLI command with CI=1 (no CLI Sentry reporting)", () => {
    const { status, calls } = run({});
    expect(status).toBe(0);
    const cli = calls.filter((c) => c.startsWith("bunx "));
    expect(cli.map((c) => c.split(" ").slice(2, 4).join(" "))).toEqual(
      expect.arrayContaining(["convex env", "convex deploy"]),
    );
    for (const call of cli) expect(call).toMatch(/^bunx CI=1 /);
  });

  it.each([
    ["https://gigfin.example", "", true],
    ["https://gigfin.example", "x-real-ip", false],
    ["http://localhost:3000", "", false],
    ["http://127.0.0.1:3000", "", false],
  ])(
    "warns about an untrusted client IP when SITE_URL=%s and the header is %j",
    (siteUrl, header, warns) => {
      const { status, stderr } = run({
        SITE_URL: siteUrl,
        GIGFIN_CLIENT_IP_HEADER: header,
      });
      expect(status).toBe(0);
      expect(/GIGFIN_CLIENT_IP_HEADER/.test(stderr)).toBe(warns);
    },
  );
});
