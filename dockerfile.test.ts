import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Guards the image build: a pinned bun base (reproducible builds) and Next.js
// telemetry off (the image must make no outbound calls on an air-gapped host).

const dockerfile = readFileSync(
  fileURLToPath(new URL("./Dockerfile", import.meta.url)),
  "utf8",
);
const lines = dockerfile.split("\n").map((l) => l.trim());

// Global ARG defaults (declared before the first FROM) usable in FROM lines.
const firstFrom = lines.findIndex((l) => /^FROM\s/i.test(l));
const globalArgs = new Map<string, string>();
for (const l of lines.slice(0, firstFrom)) {
  const m = l.match(/^ARG\s+(\w+)=(\S+)$/i);
  if (m) globalArgs.set(m[1], m[2]);
}
const expand = (s: string) =>
  s.replace(/\$\{?(\w+)\}?/g, (_, name: string) => globalArgs.get(name) ?? "");

// Split into stages: { name, image, body }.
type Stage = { name: string; image: string; body: string[] };
const stages: Stage[] = [];
for (const l of lines) {
  const m = l.match(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i);
  if (m) {
    stages.push({ image: expand(m[1]), name: m[2] ?? "", body: [] });
  } else if (stages.length > 0) {
    stages[stages.length - 1].body.push(l);
  }
}
const stage = (name: string) => {
  const s = stages.find((x) => x.name === name);
  if (!s) throw new Error(`Dockerfile has no "${name}" stage`);
  return s;
};

describe("Dockerfile", () => {
  it("pins every bun stage to one exact version", () => {
    const bunImages = stages
      .map((s) => s.image)
      .filter((i) => i.startsWith("oven/bun"));
    expect(bunImages.length).toBe(stages.length);
    for (const image of bunImages) {
      expect(image).toMatch(/^oven\/bun:\d+\.\d+\.\d+(@sha256:[0-9a-f]{64})?$/);
    }
    expect(new Set(bunImages).size).toBe(1);
  });

  it.each(["build", "runtime"])(
    "disables Next.js telemetry in the %s stage",
    (name) => {
      expect(stage(name).body).toContainEqual(
        expect.stringMatching(/^ENV\s+NEXT_TELEMETRY_DISABLED=1$/),
      );
    },
  );
});
