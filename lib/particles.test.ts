import { describe, expect, it } from "vitest";
import {
  BASE_FRAME_MS,
  bucketConnections,
  FRAME_INTERVAL_MS,
  shouldDrawFrame,
  stepScale,
} from "./particles";

describe("shouldDrawFrame (R4-14)", () => {
  it("caps drawing at about 30 frames a second", () => {
    expect(FRAME_INTERVAL_MS).toBeCloseTo(1000 / 30);
    expect(shouldDrawFrame(0, 16)).toBe(false);
    expect(shouldDrawFrame(0, 34)).toBe(true);
  });

  it("tolerates rAF jitter, so a 60 Hz display draws every other frame steadily", () => {
    // Two 60 Hz frames can arrive a hair under 33.3 ms apart.
    expect(shouldDrawFrame(0, 33.1)).toBe(true);
    expect(shouldDrawFrame(0, 2 * 16.4)).toBe(true);
    expect(shouldDrawFrame(0, 16.9)).toBe(false);
  });

  it("still lands near 30 fps on 120 and 144 Hz displays", () => {
    const fps = (hz: number) => {
      let last = 0;
      let drawn = 0;
      for (let f = 1; f <= hz; f++) {
        const now = (f * 1000) / hz;
        if (shouldDrawFrame(last, now)) {
          drawn++;
          last = now;
        }
      }
      return drawn;
    };
    expect(fps(60)).toBe(30);
    expect(fps(120)).toBe(30);
    expect(fps(144)).toBeGreaterThanOrEqual(28);
    expect(fps(144)).toBeLessThanOrEqual(36);
  });
});

describe("stepScale (R4-14)", () => {
  it("scales motion by elapsed time, so speed doesn't depend on the frame cap", () => {
    // Velocities are tuned per 60 Hz frame.
    expect(stepScale(BASE_FRAME_MS)).toBeCloseTo(1);
    expect(stepScale(1000 / 30)).toBeCloseTo(2);
    // Same distance per second at any draw rate.
    expect(30 * stepScale(1000 / 30)).toBeCloseTo(60 * stepScale(1000 / 60));
  });

  it("caps a long gap (e.g. after the tab comes back) to avoid a jump", () => {
    expect(stepScale(5_000)).toBe(4);
    expect(stepScale(-3)).toBe(0);
  });
});

describe("bucketConnections (R4-14)", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 10, y: 0 }, // 10 from #0
    { x: 100, y: 0 }, // 90 from #1, 100 from #0
    { x: 500, y: 500 }, // far from everything
  ];

  it("groups lines into a few opacity buckets so each bucket is one stroke", () => {
    const buckets = bucketConnections(points, 120, 4);
    expect(buckets).toHaveLength(4);
    const all = buckets.flat();
    // Pairs within 120: (0,1), (0,2), (1,2).
    expect(all).toHaveLength(3);
    // The closest pair is in the most opaque (last) bucket.
    expect(buckets[3]).toContainEqual([0, 1]);
    // The farthest pair is in a faint bucket.
    expect(buckets[0]).toContainEqual([0, 2]);
  });

  it("skips points farther apart than the connection distance", () => {
    expect(bucketConnections(points, 5, 4).flat()).toEqual([]);
  });
});
