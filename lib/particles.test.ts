import { describe, expect, it } from "vitest";
import {
  bucketConnections,
  FRAME_INTERVAL_MS,
  shouldDrawFrame,
} from "./particles";

describe("shouldDrawFrame (R4-14)", () => {
  it("caps drawing at about 30 frames a second", () => {
    expect(FRAME_INTERVAL_MS).toBeCloseTo(1000 / 30);
    expect(shouldDrawFrame(0, 16)).toBe(false);
    expect(shouldDrawFrame(0, 34)).toBe(true);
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
