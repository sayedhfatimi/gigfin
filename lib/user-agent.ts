// Short device labels for the sessions list.

// iPhone and iPad user agents say "like Mac OS X", so iOS is tested before
// macOS (R4-09). Chrome, Firefox and Edge on iOS identify as CriOS, FxiOS and
// EdgiOS.
export function describeDevice(ua?: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg(e|iOS|A)?\//.test(ua)
    ? "Edge"
    : /Chrome|CriOS/.test(ua)
      ? "Chrome"
      : /Firefox|FxiOS/.test(ua)
        ? "Firefox"
        : /Safari/.test(ua)
          ? "Safari"
          : "Browser";
  const os = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Windows/.test(ua)
      ? "Windows"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS|Macintosh/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} · ${os}` : browser;
}
