import type { Transition } from "motion/react";

/** Spring presets. Everything interactive moves on one of these. */
export const spring = {
  snappy: { type: "spring", stiffness: 560, damping: 40, mass: 0.7 } satisfies Transition,
  soft: { type: "spring", stiffness: 280, damping: 32, mass: 0.9 } satisfies Transition,
  // Quick and settling without overshoot (ζ≈0.93): UI state never bounces past its mark.
  pop: { type: "spring", stiffness: 420, damping: 34, mass: 0.8 } satisfies Transition,
  sheet: { type: "spring", stiffness: 380, damping: 38, mass: 0.9 } satisfies Transition,
  // Critically damped Apple-style fluid gesture handoff (bounce: 0).
  fluid: { type: "spring", bounce: 0, duration: 0.28 } satisfies Transition,
};

export const ease = {
  expo: [0.16, 1, 0.3, 1] as const,
  swift: [0.32, 0.72, 0, 1] as const,
};

/** Apple WWDC Fluid Interfaces exponential momentum projection (px). */
export function projectMomentum(velocityPxPerSec: number, decelerationRate = 0.992): number {
  if (!Number.isFinite(velocityPxPerSec) || decelerationRate <= 0 || decelerationRate >= 1) return 0;
  return (velocityPxPerSec / 1000) * decelerationRate / (1 - decelerationRate);
}

/** Apple-style progressive rubber-band resistance at boundaries. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  if (!Number.isFinite(overshoot) || dimension <= 0) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** Computes release velocity (px/s) from recent pointer samples within the last ~100ms. */
export function computeReleaseVelocity(samples: ReadonlyArray<{ pos: number; t: number }>): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  let anchor = samples[0];
  for (let i = samples.length - 2; i >= 0; i--) {
    anchor = samples[i];
    if (last.t - anchor.t >= 60) break;
  }
  const dt = last.t - anchor.t;
  if (dt <= 0) return 0;
  const v = ((last.pos - anchor.pos) / dt) * 1000;
  return Math.max(-4500, Math.min(4500, v));
}
