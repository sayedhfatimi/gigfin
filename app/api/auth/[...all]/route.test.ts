import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_SIGNATURE_HEADER,
  TRUSTED_CLIENT_IP_HEADER,
  verifyClientIp,
} from "@/lib/auth-client-ip";

const forwarded: Request[] = [];
vi.mock("@/lib/auth-server", () => {
  const record = async (request: Request) => {
    forwarded.push(request);
    return new Response("ok");
  };
  return { handler: { GET: record, POST: record } };
});

const SECRET = "route-test-secret";

beforeEach(() => {
  forwarded.length = 0;
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const signIn = (headers: Record<string, string>) =>
  new Request("http://localhost:3000/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email: "a@example.com", password: "x" }),
  });

describe("auth route client IP stamp", () => {
  it("signs the IP from the operator's header and drops client-sent stamps", async () => {
    vi.stubEnv("GIGFIN_CLIENT_IP_HEADER", "x-real-ip");
    const { POST } = await import("./route");
    await POST(
      signIn({
        "x-real-ip": "203.0.113.7",
        "x-forwarded-for": "10.9.9.9",
        [CLIENT_IP_HEADER]: "10.0.0.1",
        [CLIENT_IP_SIGNATURE_HEADER]: "forged",
        [TRUSTED_CLIENT_IP_HEADER]: "10.0.0.2",
      }),
    );
    const out = forwarded[0];
    expect(out.headers.get(CLIENT_IP_HEADER)).toBe("203.0.113.7");
    expect(out.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBeNull();
    const signature = out.headers.get(CLIENT_IP_SIGNATURE_HEADER) ?? "";
    expect(await verifyClientIp(SECRET, "203.0.113.7", signature)).toBe(true);
    // The body still reaches Better Auth.
    expect(await out.json()).toEqual({ email: "a@example.com", password: "x" });
  });

  it("stamps nothing when no client IP header is configured", async () => {
    vi.stubEnv("GIGFIN_CLIENT_IP_HEADER", "");
    const { POST } = await import("./route");
    await POST(
      signIn({
        "x-forwarded-for": "203.0.113.7",
        [CLIENT_IP_HEADER]: "10.0.0.1",
        [CLIENT_IP_SIGNATURE_HEADER]: "forged",
      }),
    );
    const out = forwarded[0];
    expect(out.headers.get(CLIENT_IP_HEADER)).toBeNull();
    expect(out.headers.get(CLIENT_IP_SIGNATURE_HEADER)).toBeNull();
  });

  it("ignores a malformed header name (with a warning) instead of failing", async () => {
    vi.stubEnv("GIGFIN_CLIENT_IP_HEADER", "x real ip");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { POST } = await import("./route");
    const res = await POST(signIn({ "x-real-ip": "203.0.113.7" }));
    expect(res.status).toBe(200);
    expect(forwarded[0].headers.get(CLIENT_IP_HEADER)).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("GIGFIN_CLIENT_IP_HEADER"),
    );
    warn.mockRestore();
  });
});
