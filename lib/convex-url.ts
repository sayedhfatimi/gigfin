// Check the browser-reachable Convex URL before creating the client:
// `new ConvexReactClient()` throws during render for an empty or relative URL,
// which used to surface as a generic Next.js error (R3-22). On success it
// returns the trimmed URL, which is what the client must be given.
export type ConvexUrlCheck =
  | { ok: true; url: string }
  | { ok: false; problem: string };

export function checkConvexUrl(raw: string): ConvexUrlCheck {
  const url = raw.trim();
  if (!url) return { ok: false, problem: "The Convex URL is not set." };
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return { ok: true, url };
    }
  } catch {
    // fall through
  }
  return { ok: false, problem: `"${url}" is not a valid http(s) URL.` };
}
