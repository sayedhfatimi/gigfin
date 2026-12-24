import { ConvexError } from "convex/values";

// The text to show a user for a failed call. Convex functions report
// user-facing failures as `ConvexError({ code, message })` (CLAUDE.md); the
// client's `err.message` for those is a raw transport string
// ("[CONVEX M(fn)] [Request ID: …] Server Error …"), so read the payload
// instead. Anything else (a redacted server error, a network failure) gets the
// caller's fallback: its text is never meant for users.
export function userMessage(err: unknown, fallback: string): string {
  if (err instanceof ConvexError) {
    const data: unknown = err.data;
    if (typeof data === "string" && data.trim()) return data;
    if (data && typeof data === "object" && "message" in data) {
      const message = (data as { message: unknown }).message;
      if (typeof message === "string" && message.trim()) return message;
    }
  }
  return fallback;
}
