import { describe, expect, it } from "vitest";
import { convexUrlProblem } from "./convex-url";

describe("convexUrlProblem (R3-22)", () => {
  it("accepts an absolute http(s) URL", () => {
    expect(convexUrlProblem("http://127.0.0.1:3210")).toBeNull();
    expect(convexUrlProblem("https://convex.example.lan")).toBeNull();
  });

  it("reports a missing URL", () => {
    expect(convexUrlProblem("")).toMatch(/not set/);
    expect(convexUrlProblem("   ")).toMatch(/not set/);
  });

  it("reports a URL the Convex client would reject", () => {
    expect(convexUrlProblem("127.0.0.1:3210")).toMatch(/not a valid/);
    expect(convexUrlProblem("ftp://host")).toMatch(/not a valid/);
    expect(convexUrlProblem("not a url")).toMatch(/not a valid/);
  });
});
