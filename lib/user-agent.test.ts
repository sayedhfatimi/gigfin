import { describe, expect, it } from "vitest";
import { describeDevice } from "./user-agent";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const WINDOWS_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const LINUX_FIREFOX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";

describe("describeDevice (R4-09)", () => {
  it("labels iPhone and iPad as iOS, not macOS ('like Mac OS X')", () => {
    expect(describeDevice(IPHONE)).toBe("Safari · iOS");
    expect(describeDevice(IPAD)).toBe("Safari · iOS");
  });

  it("keeps the other platforms", () => {
    expect(describeDevice(MAC)).toBe("Safari · macOS");
    expect(describeDevice(WINDOWS_EDGE)).toBe("Edge · Windows");
    expect(describeDevice(ANDROID)).toBe("Chrome · Android");
    expect(describeDevice(LINUX_FIREFOX)).toBe("Firefox · Linux");
  });

  it("names Chrome on iOS", () => {
    expect(describeDevice(IPHONE_CHROME)).toBe("Chrome · iOS");
  });

  it("handles a missing user agent", () => {
    expect(describeDevice(null)).toBe("Unknown device");
    expect(describeDevice(undefined)).toBe("Unknown device");
  });
});
