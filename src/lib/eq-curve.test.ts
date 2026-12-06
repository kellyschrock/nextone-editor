import { describe, expect, it } from 'vitest';
import { highCutDb, highShelfDb, labelHz, logFrequencies, lowCutDb, lowShelfDb, peakDb, peqDb, type PeqSettings } from './eq-curve';

const flat: PeqSettings = {
  lowCutHz: null,
  lowGain: 0,
  lowMidHz: 500,
  lowMidQ: 1,
  lowMidGain: 0,
  highMidHz: 4000,
  highMidQ: 1,
  highMidGain: 0,
  highGain: 0,
  highCutHz: null,
  level: 0,
};

describe('labelHz', () => {
  it('reads the display labels', () => {
    expect(labelHz('20.0Hz')).toBe(20);
    expect(labelHz('100Hz')).toBe(100);
    expect(labelHz('1.25kHz')).toBe(1250);
    expect(labelHz('10.0kHz')).toBe(10000);
    expect(labelHz('FLAT')).toBeNull();
  });
});

describe('band shapes', () => {
  it('a peak has its full gain at the center and little far away', () => {
    expect(peakDb(500, 500, 1, 6)).toBeCloseTo(6, 6);
    expect(peakDb(500, 500, 2, -9)).toBeCloseTo(-9, 6);
    expect(Math.abs(peakDb(20, 500, 1, 6))).toBeLessThan(0.2);
  });

  it('a narrower Q falls off faster', () => {
    expect(peakDb(1000, 500, 4, 6)).toBeLessThan(peakDb(1000, 500, 0.5, 6));
  });

  it('shelves reach their gain on their side and nothing on the other', () => {
    expect(lowShelfDb(20, 100, 6)).toBeCloseTo(6, 0);
    expect(Math.abs(lowShelfDb(10000, 100, 6))).toBeLessThan(0.1);
    expect(highShelfDb(20000, 8000, -6)).toBeCloseTo(-6, 0);
    expect(Math.abs(highShelfDb(50, 8000, -6))).toBeLessThan(0.1);
    expect(lowShelfDb(100, 100, 6)).toBeCloseTo(3, 1); // half the gain at the corner
  });

  it('cuts are -3 dB at the corner and 12 dB/octave beyond', () => {
    expect(lowCutDb(100, 100)).toBeCloseTo(-3.01, 1);
    expect(lowCutDb(25, 100) - lowCutDb(50, 100)).toBeCloseTo(-12, 0);
    expect(highCutDb(2000, 2000)).toBeCloseTo(-3.01, 1);
    expect(lowCutDb(1000, null)).toBe(0);
  });
});

describe('peqDb', () => {
  it('flat settings are flat', () => {
    for (const f of logFrequencies(50)) expect(peqDb(flat, f)).toBeCloseTo(0, 9);
  });

  it('level moves the whole curve', () => {
    expect(peqDb({ ...flat, level: 4 }, 1000)).toBeCloseTo(4, 9);
  });

  it('adds the bands', () => {
    const s = { ...flat, lowMidGain: 6, lowCutHz: 80 };
    expect(peqDb(s, 500)).toBeCloseTo(6 + lowCutDb(500, 80), 6);
  });
});

describe('logFrequencies', () => {
  it('spans 20 Hz to 20 kHz', () => {
    const f = logFrequencies(4);
    expect(f[0]).toBeCloseTo(20);
    expect(f[1]).toBeCloseTo(200);
    expect(f[3]).toBeCloseTo(20000);
  });
});
