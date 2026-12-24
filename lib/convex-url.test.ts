import { describe, expect, it } from "vitest";
import { checkConvexUrl } from "./convex-url";

describe("checkConvexUrl (R3-22)", () => {
  it("accepts an absolute http(s) URL", () => {
    expect(checkConvexUrl("http://127.0.0.1:3210")).toEqual({
      ok: true,
      url: "http://127.0.0.1:3210",
    });
    expect(checkConvexUrl("https://convex.example.lan")).toEqual({
      ok: true,
      url: "https://convex.example.lan",
    });
  });

  it("returns the trimmed URL to hand to the client", () => {
    // An env file line with a trailing space or newline.
    expect(checkConvexUrl("  http://127.0.0.1:3210 \n")).toEqual({
      ok: true,
      url: "http://127.0.0.1:3210",
    });
  });

  it("reports a missing URL", () => {
    for (const empty of ["", "   "]) {
      const res = checkConvexUrl(empty);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.problem).toMatch(/not set/);
    }
  });

  it("reports a URL the Convex client would reject", () => {
    for (const bad of ["127.0.0.1:3210", "ftp://host", "not a url"]) {
      const res = checkConvexUrl(bad);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) expect(res.problem).toMatch(/not a valid/);
    }
  });
});
