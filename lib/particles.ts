// Drawing budget for the ambient particle background (R4-14, R3-21).

export const FRAME_INTERVAL_MS = 1000 / 30;

// rAF timestamps jitter by a fraction of a millisecond, so two 60 Hz frames can
// land just under 33.3 ms apart; a strict cap would then skip a frame and the
// rate would wobble between 20 and 30 fps. Accept frames from 85% of the
// interval.
const JITTER_TOLERANCE = 0.85;

// Whether enough time has passed since the last drawn frame (a ~30 fps cap;
// requestAnimationFrame runs at the display rate, up to 144 Hz).
export function shouldDrawFrame(
  lastDrawn: number,
  now: number,
  interval = FRAME_INTERVAL_MS,
): boolean {
  return now - lastDrawn >= interval * JITTER_TOLERANCE;
}

// Particle velocities are tuned per 60 Hz frame.
export const BASE_FRAME_MS = 1000 / 60;
const MAX_STEP = 4;

// How many 60 Hz frames' worth of motion to apply for `elapsedMs`, so the
// particles move at the same speed whatever the draw rate. Long gaps are
// capped to avoid a visible jump.
export function stepScale(elapsedMs: number): number {
  return Math.min(MAX_STEP, Math.max(0, elapsedMs / BASE_FRAME_MS));
}

type Point = { x: number; y: number };

// Pairs of points closer than `maxDistance`, grouped into `buckets` bands of
// line opacity (index 0 faintest, last most opaque: closer pairs draw
// stronger). Each band can then be drawn as one path with one stroke(),
// instead of one stroke per line.
export function bucketConnections(
  points: readonly Point[],
  maxDistance: number,
  buckets: number,
): [number, number][][] {
  const out: [number, number][][] = Array.from({ length: buckets }, () => []);
  const maxSq = maxDistance * maxDistance;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const dx = points[i].x - points[j].x;
      const dy = points[i].y - points[j].y;
      const distSq = dx * dx + dy * dy;
      if (distSq >= maxSq) continue;
      const strength = 1 - Math.sqrt(distSq) / maxDistance; // (0, 1]
      const bucket = Math.min(buckets - 1, Math.floor(strength * buckets));
      out[bucket].push([i, j]);
    }
  }
  return out;
}
