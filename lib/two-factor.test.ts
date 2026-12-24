import { describe, expect, it } from "vitest";
import {
  backupCodesText,
  formatSetupKey,
  totpSetupKey,
  twoFactorAction,
} from "./two-factor";

describe("twoFactorAction (R4-02)", () => {
  it("offers nothing while the session is still loading", () => {
    // useSession() reports no data while pending: the card used to read that
    // as "2FA off" and offer Enable, which replaces an existing secret.
    expect(twoFactorAction({ isPending: true, data: null })).toBe("loading");
    expect(twoFactorAction({ isPending: true, data: null, error: null })).toBe(
      "loading",
    );
  });

  it("reports an error, not endless loading, when the session didn't load", () => {
    expect(
      twoFactorAction({
        isPending: false,
        data: null,
        error: new Error("network"),
      }),
    ).toBe("error");
    // Resolved but with no user: nothing safe to offer either.
    expect(twoFactorAction({ isPending: false, data: null })).toBe("error");
    expect(
      twoFactorAction({ isPending: false, data: { user: undefined } }),
    ).toBe("error");
  });

  it("keeps the action when a refetch fails but the session data is still there", () => {
    // Better Auth keeps `data` when a background refetch errors (e.g. on focus
    // after a laptop wakes): the user's 2FA state is still known.
    expect(
      twoFactorAction({
        isPending: false,
        error: new Error("network"),
        data: { user: { twoFactorEnabled: true } },
      }),
    ).toBe("disable");
    expect(
      twoFactorAction({
        isPending: false,
        error: new Error("network"),
        data: { user: { twoFactorEnabled: false } },
      }),
    ).toBe("enable");
  });

  it("offers Disable when 2FA is on and Enable when it is off", () => {
    expect(
      twoFactorAction({
        isPending: false,
        data: { user: { twoFactorEnabled: true } },
      }),
    ).toBe("disable");
    expect(
      twoFactorAction({
        isPending: false,
        data: { user: { twoFactorEnabled: false } },
      }),
    ).toBe("enable");
    expect(
      twoFactorAction({
        isPending: false,
        data: { user: { twoFactorEnabled: null } },
      }),
    ).toBe("enable");
  });
});

describe("totpSetupKey (R4-15)", () => {
  const uri =
    "otpauth://totp/GigFin:sam%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DP&issuer=GigFin&digits=6&period=30";

  it("reads the secret from the otpauth URI", () => {
    expect(totpSetupKey(uri)).toBe("JBSWY3DPEHPK3PXPJBSWY3DP");
  });

  it("returns null when there is no secret", () => {
    expect(totpSetupKey("otpauth://totp/GigFin?issuer=GigFin")).toBeNull();
    expect(totpSetupKey("garbage")).toBeNull();
  });

  it("groups the key in fours for typing", () => {
    expect(formatSetupKey("JBSWY3DPEHPK3PXPJBSWY3DP")).toBe(
      "JBSW Y3DP EHPK 3PXP JBSW Y3DP",
    );
    expect(formatSetupKey("ABCDEF")).toBe("ABCD EF");
  });
});

describe("backupCodesText (R4-15)", () => {
  it("lists one code per line under a heading", () => {
    const text = backupCodesText(["aaaa-1111", "bbbb-2222"]);
    expect(text).toContain("GigFin backup codes");
    expect(text).toMatch(/\naaaa-1111\nbbbb-2222\n$/);
  });
});
