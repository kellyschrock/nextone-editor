/**
 * Frequency response of the amp's parametric EQ, for drawing its curve.
 *
 * The bands are standard analog filter shapes (the RBJ cookbook prototypes): low cut, low shelf, two peaking
 * mids, high shelf, high cut, then the output level. BOSS doesn't publish the shelf frequencies or the cut
 * slopes, so LOW_SHELF_HZ, HIGH_SHELF_HZ and the 12 dB/octave cuts are assumptions: the curve is a guide to
 * what the settings do, not a measurement.
 */

export const LOW_SHELF_HZ = 100;
export const HIGH_SHELF_HZ = 8000;
/** Butterworth: the cut filters' Q (12 dB/octave). */
const CUT_Q = Math.SQRT1_2;
/** Shelf slope (RBJ S = 1). */
const SHELF_Q = Math.SQRT1_2;

export const MIN_HZ = 20;
export const MAX_HZ = 20000;

/** Frequency in Hz of a display label like "20.0Hz" or "1.25kHz"; null for "FLAT" (the cut is off). */
export function labelHz(label: string): number | null {
  const m = /^([\d.]+)\s*(k?)Hz$/i.exec(label.trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] ? 1000 : 1);
}

export interface PeqSettings {
  lowCutHz: number | null;
  lowGain: number;
  lowMidHz: number;
  lowMidQ: number;
  lowMidGain: number;
  highMidHz: number;
  highMidQ: number;
  highMidGain: number;
  highGain: number;
  highCutHz: number | null;
  level: number;
}

/** |a + b·s + c·s²| at s = j·x. */
function mag(a: number, b: number, c: number, x: number): number {
  return Math.hypot(a - c * x * x, b * x);
}

/** Gain in dB of the ratio of two quadratics (a0 + a1 s + a2 s²) / (b0 + b1 s + b2 s²) at s = j·x. */
function ratioDb(n: [number, number, number], d: [number, number, number], x: number): number {
  return 20 * Math.log10(mag(...n, x) / mag(...d, x));
}

export function peakDb(f: number, f0: number, q: number, gainDb: number): number {
  if (gainDb === 0) return 0;
  const A = 10 ** (gainDb / 40);
  return ratioDb([1, A / q, 1], [1, 1 / (A * q), 1], f / f0);
}

export function lowShelfDb(f: number, f0: number, gainDb: number): number {
  if (gainDb === 0) return 0;
  const A = 10 ** (gainDb / 40);
  const k = Math.sqrt(A) / SHELF_Q;
  return 20 * Math.log10(A) + ratioDb([A, k, 1], [1, k, A], f / f0);
}

export function highShelfDb(f: number, f0: number, gainDb: number): number {
  if (gainDb === 0) return 0;
  const A = 10 ** (gainDb / 40);
  const k = Math.sqrt(A) / SHELF_Q;
  return 20 * Math.log10(A) + ratioDb([1, k, A], [A, k, 1], f / f0);
}

export function lowCutDb(f: number, f0: number | null): number {
  return f0 === null ? 0 : ratioDb([0, 0, 1], [1, 1 / CUT_Q, 1], f / f0);
}

export function highCutDb(f: number, f0: number | null): number {
  return f0 === null ? 0 : ratioDb([1, 0, 0], [1, 1 / CUT_Q, 1], f / f0);
}

/** Total response in dB at frequency `f`. */
export function peqDb(s: PeqSettings, f: number): number {
  return (
    lowCutDb(f, s.lowCutHz) +
    lowShelfDb(f, LOW_SHELF_HZ, s.lowGain) +
    peakDb(f, s.lowMidHz, s.lowMidQ, s.lowMidGain) +
    peakDb(f, s.highMidHz, s.highMidQ, s.highMidGain) +
    highShelfDb(f, HIGH_SHELF_HZ, s.highGain) +
    highCutDb(f, s.highCutHz) +
    s.level
  );
}

/** `n` frequencies spaced evenly on a log scale from MIN_HZ to MAX_HZ. */
export function logFrequencies(n: number): number[] {
  const lo = Math.log10(MIN_HZ);
  const hi = Math.log10(MAX_HZ);
  return Array.from({ length: n }, (_, i) => 10 ** (lo + ((hi - lo) * i) / (n - 1)));
}
