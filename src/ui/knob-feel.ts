/**
 * How knobs and dials respond to dragging and the scroll wheel (no DOM here, so it can be tested).
 *
 * Drag is vertical and relative: the knob never jumps to the pointer. Slow movement is fine control,
 * one step every few pixels whatever the range, so a small tweak is easy; faster movement covers more
 * ground, so the whole range of a big parameter is still one swipe. Shift is always extra fine. A few
 * pixels of dead zone keep a click from changing anything, and the value only moves once the drag has
 * gone a whole step past it, so a shaky hand can't flicker between two values.
 *
 * The wheel moves one step per notch of a mouse wheel; a trackpad's stream of small scroll events is
 * collected until it adds up to a notch.
 */

/** Drag distance before anything changes. */
export const DEAD_ZONE_PX = 4;
/** Fine control: pixels per step. */
const FINE_PX = 6;
/** Ranges with few steps (types, small counts) spread over at least this distance. */
const SMALL_RANGE_PX = 120;
/** A fast drag covers the whole range in about this distance. */
const FAST_RANGE_PX = 250;
/** Pointer speeds (px/ms) where the drag rate starts to rise from fine, and where it reaches fast. */
const SLOW_SPEED = 0.15;
const FAST_SPEED = 1.2;
/** Wheel distance (px) that counts as one notch. */
export const NOTCH_PX = 40;

/** Value change per pixel for slow (fine) drags. */
export function finePerPx(span: number): number {
  return 1 / Math.max(FINE_PX, SMALL_RANGE_PX / Math.max(1, span));
}

/** Value change per pixel for fast drags. */
export function fastPerPx(span: number): number {
  return Math.max(finePerPx(span), span / FAST_RANGE_PX);
}

/** Value change per pixel at pointer `speed` (px/ms). */
export function dragRate(span: number, speed: number, shift: boolean): number {
  const fine = finePerPx(span);
  if (shift) return fine / 2;
  const t = Math.min(1, Math.max(0, (speed - SLOW_SPEED) / (FAST_SPEED - SLOW_SPEED)));
  return fine + (fastPerPx(span) - fine) * t * t * (3 - 2 * t);
}

/** One drag gesture, from pointer down to pointer up. */
export class DragFeel {
  private travel = 0;
  private pos: number;
  private shown: number;
  private speed = 0;

  constructor(
    private readonly min: number,
    private readonly max: number,
    start: number,
  ) {
    this.pos = start;
    this.shown = start;
  }

  /**
   * The pointer moved `up` pixels (negative = down) over `dt` ms. Returns the new value, or null when
   * the value doesn't change.
   */
  move(up: number, dt: number, shift: boolean): number | null {
    if (this.travel < DEAD_ZONE_PX) {
      // The dead zone itself doesn't count toward the value; the rest of a big first move does.
      const used = Math.min(Math.abs(up), DEAD_ZONE_PX - this.travel);
      this.travel += used;
      up -= Math.sign(up) * used;
      if (up === 0) return null;
    }
    const instant = Math.abs(up) / Math.max(1, dt);
    this.speed = this.speed * 0.6 + instant * 0.4;
    const rate = dragRate(this.max - this.min, this.speed, shift);
    this.pos = Math.min(this.max, Math.max(this.min, this.pos + up * rate));
    const diff = this.pos - this.shown;
    const steps = Math.trunc(diff + Math.sign(diff) * 1e-9); // 6 × 1/6 is a whole step, not 0.999…
    if (steps === 0) return null;
    this.shown += steps;
    return this.shown;
  }
}

/** Wheel events of one control: turns scroll distance into steps (positive = increase). */
export class WheelFeel {
  private acc = 0;

  /** `deltaX`/`deltaY` in pixels, as WheelEvent gives them (Shift+wheel arrives as deltaX). */
  steps(deltaX: number, deltaY: number): number {
    const d = -(Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX);
    if (d === 0) return 0;
    if (Math.abs(d) >= NOTCH_PX) {
      this.acc = 0;
      return Math.sign(d); // a mouse wheel notch: one step, however big the platform's delta is
    }
    if (Math.sign(d) !== Math.sign(this.acc)) this.acc = 0;
    this.acc += d;
    if (Math.abs(this.acc) < NOTCH_PX) return 0;
    const s = Math.sign(this.acc);
    this.acc -= s * NOTCH_PX;
    return s;
  }
}

/** Wheel event deltas in pixels (lines and pages converted). */
export function wheelPixels(deltaX: number, deltaY: number, deltaMode: number): [number, number] {
  const k = deltaMode === 1 ? NOTCH_PX : deltaMode === 2 ? NOTCH_PX * 10 : 1;
  return [deltaX * k, deltaY * k];
}
