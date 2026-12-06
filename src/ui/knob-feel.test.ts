import { describe, expect, it } from 'vitest';
import { DEAD_ZONE_PX, DragFeel, dragRate, fastPerPx, finePerPx, NOTCH_PX, WheelFeel, wheelPixels } from './knob-feel';

/** Drag `px` pixels up (negative = down) in moves of `chunk` px, `dt` ms apart; returns the last value set. */
function drag(feel: DragFeel, px: number, dt: number, start: number, chunk = 1): number {
  let v = start;
  for (let done = 0; done < Math.abs(px); done += chunk) v = feel.move(Math.sign(px) * Math.min(chunk, Math.abs(px) - done), dt, false) ?? v;
  return v;
}

describe('drag rate', () => {
  it('fine control is one step per 6 px on a 0-100 knob', () => {
    expect(1 / finePerPx(100)).toBe(6);
  });

  it('fine control is the same for big ranges', () => {
    expect(1 / finePerPx(2000)).toBe(6);
  });

  it('a few-step range gets more distance per step', () => {
    expect(1 / finePerPx(5)).toBe(24);
  });

  it('fast drags cover a big range in about 250 px', () => {
    expect(fastPerPx(2000) * 250).toBeCloseTo(2000);
  });

  it('rises with speed and Shift is finer still', () => {
    const slow = dragRate(100, 0.05, false);
    const mid = dragRate(100, 0.6, false);
    const fast = dragRate(100, 3, false);
    expect(slow).toBe(finePerPx(100));
    expect(mid).toBeGreaterThan(slow);
    expect(fast).toBe(fastPerPx(100));
    expect(dragRate(100, 3, true)).toBe(finePerPx(100) / 2);
  });
});

describe('DragFeel', () => {
  it('a click with a small wobble changes nothing', () => {
    const f = new DragFeel(0, 100, 50);
    expect(f.move(1, 16, false)).toBeNull();
    expect(f.move(-1, 16, false)).toBeNull();
    expect(f.move(1, 16, false)).toBeNull();
  });

  it('a first move bigger than the dead zone counts beyond it', () => {
    const f = new DragFeel(0, 2000, 1000);
    expect(f.move(-200, 80, false)).toBeLessThan(1000 - 100); // one merged fast move down
  });

  it('a slow drag moves one step at a time', () => {
    const f = new DragFeel(0, 100, 50);
    // past the dead zone, 6 px of slow drag is one step
    expect(drag(f, DEAD_ZONE_PX + 6, 50, 50)).toBe(51);
    expect(drag(f, 6, 50, 51)).toBe(52);
  });

  it('a slow 60 px drag on a 2000 ms range moves only about 10', () => {
    const f = new DragFeel(0, 2000, 500);
    const v = drag(f, DEAD_ZONE_PX + 60, 50, 500);
    expect(v).toBeGreaterThanOrEqual(509);
    expect(v).toBeLessThanOrEqual(511);
  });

  it('a fast flick (16 px every 8 ms) covers a big range in about one swipe', () => {
    const f = new DragFeel(0, 2000, 0);
    expect(drag(f, 320, 8, 0, 16)).toBe(2000);
  });

  it('jitter at a step boundary does not flicker', () => {
    const f = new DragFeel(0, 100, 50);
    let v = drag(f, DEAD_ZONE_PX + 6, 50, 50);
    expect(v).toBe(51);
    const seen = new Set<number>();
    for (let i = 0; i < 20; i++) {
      v = f.move(i % 2 ? 1 : -1, 50, false) ?? v;
      seen.add(v);
    }
    expect([...seen]).toEqual([51]);
  });

  it('turns around right away at the end of the range', () => {
    const f = new DragFeel(0, 100, 98);
    let v = drag(f, 200, 50, 98);
    expect(v).toBe(100);
    v = drag(f, -6, 50, v);
    expect(v).toBe(99);
  });
});

describe('WheelFeel', () => {
  it('one mouse-wheel notch is one step, whatever the delta size', () => {
    const w = new WheelFeel();
    expect(w.steps(0, -100)).toBe(1);
    expect(w.steps(0, -120)).toBe(1);
    expect(w.steps(0, 53)).toBe(-1);
  });

  it('collects small trackpad deltas into steps', () => {
    const w = new WheelFeel();
    let total = 0;
    for (let i = 0; i < 20; i++) total += w.steps(0, -4); // 80 px up
    expect(total).toBe(80 / NOTCH_PX);
  });

  it('a direction change starts collecting again', () => {
    const w = new WheelFeel();
    expect(w.steps(0, -30)).toBe(0);
    expect(w.steps(0, 30)).toBe(0); // not a step down from the leftover
    expect(w.steps(0, 15)).toBe(-1);
  });

  it('Shift+wheel (sent as deltaX) works in both directions', () => {
    const w = new WheelFeel();
    expect(w.steps(-100, 0)).toBe(1);
    expect(w.steps(100, 0)).toBe(-1);
  });

  it('converts line and page deltas to pixels', () => {
    expect(wheelPixels(0, 3, 1)).toEqual([0, 3 * NOTCH_PX]);
    expect(wheelPixels(0, 1, 2)).toEqual([0, NOTCH_PX * 10]);
    expect(wheelPixels(2, 5, 0)).toEqual([2, 5]);
  });
});
