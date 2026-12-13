import { computeReleaseVelocity, projectMomentum } from "./motion";

// Ignore stale flick velocity after the finger stops. A gesture that turns
// back towards the starting point can cancel without skipping a clip.
export function shortSwipeRelease(y: number, height: number, samples: { pos: number; t: number }[], now: number) {
  const last = samples.at(-1);
  const speed = last && now - last.t < 85 ? computeReleaseVelocity(samples) : 0;
  const projected = y + projectMomentum(speed);
  const distance = Math.abs(y);
  const forward = y * speed >= 0;
  const advance = distance >= height * .18
    ? forward || projected * Math.sign(y) > height * .12
    : forward && distance >= 24 && Math.abs(projected) > height * .22;
  const delta = advance ? (y < 0 ? 1 : -1) : 0;
  const remaining = Math.abs(-delta * height - y);
  const duration = Math.min(230, Math.max(110, 1000 * remaining / Math.max(height * 3.5, Math.abs(speed))));
  return { delta, duration };
}
