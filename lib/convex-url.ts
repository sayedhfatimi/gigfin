// Why the browser-reachable Convex URL can't be used, or null when it can.
// `new ConvexReactClient()` throws during render for an empty or relative URL,
// which used to surface as a generic Next.js error (R3-22).
export function convexUrlProblem(url: string): string | null {
  const value = url.trim();
  if (!value) return "The Convex URL is not set.";
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return null;
    }
  } catch {
    // fall through
  }
  return `"${value}" is not a valid http(s) URL.`;
}
