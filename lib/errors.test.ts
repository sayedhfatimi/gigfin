import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { userMessage } from "./errors";

// What the Convex client hands a `catch` for a server-side
// `throw new ConvexError({ code, message })`: `.data` carries the payload, but
// `.message` is the raw transport string the toasts used to show (R3-08).
function clientSideConvexError(data: unknown) {
  const err = new ConvexError(data as string);
  err.message = `[CONVEX M(odometers:end)] [Request ID: 1a2b3c] Server Error\nUncaught ConvexError: ${JSON.stringify(data)}`;
  return err;
}

describe("userMessage", () => {
  it("prefers ConvexError.data.message over the raw client message", () => {
    const err = clientSideConvexError({
      code: "INVALID_INPUT",
      message: "End reading must be greater than or equal to start reading.",
    });
    expect(err.message).toContain("[CONVEX M(odometers:end)]");
    expect(userMessage(err, "Failed to save")).toBe(
      "End reading must be greater than or equal to start reading.",
    );
  });

  it("accepts a ConvexError whose data is a plain string", () => {
    expect(userMessage(clientSideConvexError("Nope"), "Failed")).toBe("Nope");
  });

  it("falls back when ConvexError data has no usable message", () => {
    expect(userMessage(clientSideConvexError({ code: "X" }), "Failed")).toBe(
      "Failed",
    );
    expect(
      userMessage(
        clientSideConvexError({ code: "X", message: "  " }),
        "Failed",
      ),
    ).toBe("Failed");
  });

  it("never shows the raw text of other errors (redacted server errors, network)", () => {
    const raw = new Error(
      "[CONVEX M(shifts:end)] [Request ID: 9f] Server Error",
    );
    expect(userMessage(raw, "Failed to end shift")).toBe("Failed to end shift");
    expect(userMessage("boom", "Failed")).toBe("Failed");
    expect(userMessage(undefined, "Failed")).toBe("Failed");
  });
});
