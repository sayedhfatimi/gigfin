import { describe, expect, it } from "vitest";
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_SIGNATURE_HEADER,
  pickClientIp,
  signClientIp,
  TRUSTED_CLIENT_IP_HEADER,
  trustedClientIpHeaders,
  verifyClientIp,
} from "./auth-client-ip";

describe("pickClientIp", () => {
  const h = (value: string) => new Headers({ "x-forwarded-for": value });

  it("takes the last entry (the one the nearest proxy added)", () => {
    expect(pickClientIp(h("6.6.6.6, 203.0.113.7"), "x-forwarded-for")).toBe(
      "203.0.113.7",
    );
    expect(pickClientIp(h(" 203.0.113.7 "), "X-Forwarded-For")).toBe(
      "203.0.113.7",
    );
  });

  it("returns null with no configured header, or when it is absent", () => {
    expect(pickClientIp(h("203.0.113.7"), undefined)).toBeNull();
    expect(pickClientIp(h("203.0.113.7"), "  ")).toBeNull();
    expect(pickClientIp(h("203.0.113.7"), "x-real-ip")).toBeNull();
    expect(pickClientIp(h(" , "), "x-forwarded-for")).toBeNull();
  });
});

describe("client IP stamp", () => {
  it("verifies only a signature made with the same secret and IP", async () => {
    const sig = await signClientIp("s1", "203.0.113.7");
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyClientIp("s1", "203.0.113.7", sig)).toBe(true);
    expect(await verifyClientIp("s2", "203.0.113.7", sig)).toBe(false);
    expect(await verifyClientIp("s1", "203.0.113.8", sig)).toBe(false);
    expect(await verifyClientIp("s1", "203.0.113.7", sig.slice(1))).toBe(false);
  });

  it("trusts a valid stamp and strips everything else", async () => {
    const valid = new Headers({
      [CLIENT_IP_HEADER]: "203.0.113.7",
      [CLIENT_IP_SIGNATURE_HEADER]: await signClientIp("s1", "203.0.113.7"),
      [TRUSTED_CLIENT_IP_HEADER]: "10.0.0.1",
    });
    const out = await trustedClientIpHeaders(valid, "s1");
    expect(out.get(TRUSTED_CLIENT_IP_HEADER)).toBe("203.0.113.7");
    expect(out.get(CLIENT_IP_HEADER)).toBeNull();
    expect(out.get(CLIENT_IP_SIGNATURE_HEADER)).toBeNull();

    expect(
      (await trustedClientIpHeaders(valid, undefined)).get(
        TRUSTED_CLIENT_IP_HEADER,
      ),
    ).toBeNull();
    const forged = new Headers({
      [CLIENT_IP_HEADER]: "203.0.113.7",
      [CLIENT_IP_SIGNATURE_HEADER]: "ab".repeat(32),
      [TRUSTED_CLIENT_IP_HEADER]: "10.0.0.1",
    });
    expect(
      (await trustedClientIpHeaders(forged, "s1")).get(
        TRUSTED_CLIENT_IP_HEADER,
      ),
    ).toBeNull();
  });
});
