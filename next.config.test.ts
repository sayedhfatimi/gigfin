import { describe, expect, it } from "vitest";
import nextConfig from "./next.config";

// R2-19: the app must not be frameable (clickjacking on settings actions).
describe("next.config headers", () => {
  it("forbids framing on every route", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    const headers = Object.fromEntries(
      (all?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["content-security-policy"]).toBe("frame-ancestors 'none'");
  });
});
