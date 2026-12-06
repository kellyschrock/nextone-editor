/**
 * Paragraphic EQ: the parametric EQ's frequency response as a curve, with a point per band to drag.
 *
 * LOW-MID and HIGH-MID move in frequency (sideways) and gain (up/down); the wheel over them sets the width
 * (Q). LOW and HIGH (the shelves) move up and down; LOW CUT and HIGH CUT move sideways. A point follows the
 * pointer from where it was grabbed, snaps to the amp's steps, and only changes once the pointer is well past
 * the middle between two steps, so it doesn't flicker. Shift locks the drag to its main direction. Double-click
 * a point to reset it; arrow keys move a focused point. The dials under the graph stay for exact values.
 */

import { displayFor, formatValue } from '../lib/display';
import { HIGH_SHELF_HZ, labelHz, LOW_SHELF_HZ, peqDb, type PeqSettings } from '../lib/eq-curve';
import { getParam } from '../lib/params';
import { DEAD_ZONE_PX } from './knob-feel';
import { bindLifetime, onWheelSteps } from './controls';
import type { AmpStore } from './store';

const SVG = 'http://www.w3.org/2000/svg';
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

// Geometry, in viewBox units. The width follows the graph's real width (one unit = one pixel), so text and
// points keep their size in narrow blocks; the height is fixed.
const H = 280;
const L = 36;
const R = 12;
const T = 12;
const B = 24;
const PH = H - T - B;
const MIN_W = 320;
/** Shown frequency range; the cuts' FLAT settings sit at the ends. */
const LO_HZ = 15;
const HI_HZ = 22000;
const LOW_CUT_FLAT_HZ = 15;
const HIGH_CUT_FLAT_HZ = 22000;
const DB = 20;
/** A snapped value changes once the pointer is this far (in steps) from it: past the midpoint, plus some. */
const HYSTERESIS = 0.7;

const yOf = (db: number) => T + (PH * (DB - Math.max(-DB, Math.min(DB, db)))) / (2 * DB);
const dbPerUnit = (2 * DB) / PH;

type Key = 'low_cut' | 'low_gain' | 'lowmid_freq' | 'lowmid_q' | 'lowmid_gain' | 'highmid_freq' | 'highmid_q' | 'highmid_gain' | 'high_gain' | 'high_cut' | 'level';
const KEYS: Key[] = ['low_cut', 'low_gain', 'lowmid_freq', 'lowmid_q', 'lowmid_gain', 'highmid_freq', 'highmid_q', 'highmid_gain', 'high_gain', 'high_cut', 'level'];

/** Hz of each setting of a frequency parameter, ascending (FLAT cuts at the ends of the graph). */
function hzList(path: string, flatHz: number): number[] {
  return (displayFor(path).options ?? []).map((label) => labelHz(label) ?? flatHz);
}

/** Fractional position of `hz` in the ascending list `hzs` (log-interpolated between neighbors). */
function fractionalIndex(hzs: number[], hz: number): number {
  if (hz <= hzs[0]) return 0;
  for (let i = 0; i < hzs.length - 1; i++) {
    if (hz <= hzs[i + 1]) return i + Math.log(hz / hzs[i]) / Math.log(hzs[i + 1] / hzs[i]);
  }
  return hzs.length - 1;
}

/** Snap a fractional value to whole steps, keeping `current` until the value is clearly past the midpoint. */
function snap(raw: number, current: number, min: number, max: number): number {
  const v = Math.abs(raw - current) < HYSTERESIS ? current : Math.round(raw);
  return Math.min(max, Math.max(min, v));
}

interface Band {
  id: string;
  short: string;
  name: string;
  kind: 'cut' | 'shelf' | 'mid';
  freq?: Key;
  hzs?: number[];
  gain?: Key;
  q?: Key;
  /** Where the point sits. */
  hz: () => number;
  /** Reset (double-click): gain to 0, a cut to FLAT. */
  reset: () => void;
}

/** The curve for the parametric EQ whose settings are `${base}.${prefix}low_cut` and so on. */
export function peqGraph(store: AmpStore, base: string, prefix = ''): HTMLElement {
  const path = (k: Key) => `${base}.${prefix}${k}`;
  const num = (k: Key) => store.getNumber(path(k));
  const range = (k: Key) => {
    const p = getParam(path(k)).param;
    return { min: p.min, max: p.max };
  };
  const lowCutHzs = hzList(path('low_cut'), LOW_CUT_FLAT_HZ);
  const highCutHzs = hzList(path('high_cut'), HIGH_CUT_FLAT_HZ);
  const midHzs = hzList(path('lowmid_freq'), 0);
  const qs = (displayFor(path('lowmid_q')).options ?? []).map(Number);

  const settings = (): PeqSettings => ({
    lowCutHz: labelHz(formatValue(path('low_cut'), num('low_cut'))),
    lowGain: num('low_gain'),
    lowMidHz: midHzs[num('lowmid_freq')],
    lowMidQ: qs[num('lowmid_q')],
    lowMidGain: num('lowmid_gain'),
    highMidHz: midHzs[num('highmid_freq')],
    highMidQ: qs[num('highmid_q')],
    highMidGain: num('highmid_gain'),
    highGain: num('high_gain'),
    highCutHz: labelHz(formatValue(path('high_cut'), num('high_cut'))),
    level: num('level'),
  });

  const bands: Band[] = [
    { id: 'lc', short: 'LC', name: 'Low cut', kind: 'cut', freq: 'low_cut', hzs: lowCutHzs, hz: () => lowCutHzs[num('low_cut')], reset: () => store.set(path('low_cut'), range('low_cut').min) },
    { id: 'l', short: 'L', name: 'Low', kind: 'shelf', gain: 'low_gain', hz: () => LOW_SHELF_HZ / 2, reset: () => store.set(path('low_gain'), 0) },
    { id: 'lm', short: 'LM', name: 'Low-mid', kind: 'mid', freq: 'lowmid_freq', hzs: midHzs, gain: 'lowmid_gain', q: 'lowmid_q', hz: () => midHzs[num('lowmid_freq')], reset: () => store.set(path('lowmid_gain'), 0) },
    { id: 'hm', short: 'HM', name: 'High-mid', kind: 'mid', freq: 'highmid_freq', hzs: midHzs, gain: 'highmid_gain', q: 'highmid_q', hz: () => midHzs[num('highmid_freq')], reset: () => store.set(path('highmid_gain'), 0) },
    { id: 'h', short: 'H', name: 'High', kind: 'shelf', gain: 'high_gain', hz: () => HIGH_SHELF_HZ * 2, reset: () => store.set(path('high_gain'), 0) },
    { id: 'hc', short: 'HC', name: 'High cut', kind: 'cut', freq: 'high_cut', hzs: highCutHzs, hz: () => highCutHzs[num('high_cut')], reset: () => store.set(path('high_cut'), range('high_cut').max) },
  ];

  /** The point's height: gain bands at their gain (plus level), cuts on the curve. */
  const pointDb = (b: Band) => (b.gain ? num(b.gain) + num('level') : peqDb(settings(), b.hz()));

  const describe = (b: Band) =>
    [b.name.toUpperCase(), b.freq && formatValue(path(b.freq), num(b.freq)), b.q && `Q ${formatValue(path(b.q), num(b.q))}`, b.gain && formatValue(path(b.gain), num(b.gain))]
      .filter(Boolean)
      .join(' · ');

  // ---- geometry (per graph: the width changes with the block's)
  let W = 680;
  let PW = W - L - R;
  const xOf = (hz: number) => L + (PW * Math.log(hz / LO_HZ)) / Math.log(HI_HZ / LO_HZ);
  const hzOf = (x: number) => LO_HZ * (HI_HZ / LO_HZ) ** ((x - L) / PW);

  // ---- DOM
  const root = document.createElement('div');
  root.className = 'peq-graph';
  const readout = document.createElement('div');
  readout.className = 'peq-readout';
  const hint = 'Drag a point · scroll on LM/HM for width (Q) · double-click to reset';
  readout.textContent = hint;
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'peq-svg', role: 'group', 'aria-label': 'Parametric EQ curve' });
  root.append(readout, g);

  const clipId = `peq-clip-${Math.random().toString(36).slice(2)}`;
  const defs = svg('defs');
  const clip = svg('clipPath', { id: clipId });
  const clipRect = svg('rect', { x: L, y: T, height: PH });
  clip.append(clipRect);
  defs.append(clip);
  const bg = svg('rect', { x: L, y: T, height: PH, class: 'peq-bg' });
  const grid = svg('g');
  g.append(defs, bg, grid);

  /** Size the frame and redraw the grid for the current width. */
  const layout = () => {
    g.setAttribute('viewBox', `0 0 ${W} ${H}`);
    clipRect.setAttribute('width', String(PW));
    bg.setAttribute('width', String(PW));
    grid.replaceChildren();
    for (const db of [-20, -15, -10, -5, 0, 5, 10, 15, 20]) {
      grid.append(svg('line', { x1: L, x2: L + PW, y1: yOf(db), y2: yOf(db), class: db === 0 ? 'peq-grid zero' : db % 10 ? 'peq-grid minor' : 'peq-grid' }));
      if (db % 10 === 0) {
        const t = svg('text', { x: L - 6, y: yOf(db) + 4, class: 'peq-axis', 'text-anchor': 'end' });
        t.textContent = db > 0 ? `+${db}` : String(db);
        grid.append(t);
      }
    }
    for (const [hz, label] of [[20, '20'], [50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k']] as const) {
      grid.append(svg('line', { x1: xOf(hz), x2: xOf(hz), y1: T, y2: T + PH, class: 'peq-grid' }));
      const t = svg('text', { x: xOf(hz), y: H - 7, class: 'peq-axis', 'text-anchor': 'middle' });
      t.textContent = label;
      grid.append(t);
    }
  };
  layout();

  const fill = svg('path', { class: 'peq-fill', 'clip-path': `url(#${clipId})` });
  const curve = svg('path', { class: 'peq-curve', 'clip-path': `url(#${clipId})` });
  g.append(fill, curve);

  const points = bands.map((b) => {
    const node = svg('g', { class: `peq-point ${b.kind}`, tabindex: 0, role: 'slider', 'aria-label': `${b.name} band` });
    const circle = svg('circle', { r: 12 });
    const text = svg('text', { 'text-anchor': 'middle', y: 4 });
    text.textContent = b.short;
    node.append(circle, text);
    g.append(node);
    wirePoint(b, node);
    return { b, node };
  });

  const samples = Array.from({ length: 241 }, (_, i) => LO_HZ * (HI_HZ / LO_HZ) ** (i / 240));
  let active: Band | null = null;

  const draw = () => {
    const s = settings();
    const pts = samples.map((f) => `${xOf(f).toFixed(1)},${yOf(peqDb(s, f)).toFixed(1)}`);
    curve.setAttribute('d', `M${pts.join('L')}`);
    fill.setAttribute('d', `M${xOf(LO_HZ)},${yOf(0)}L${pts.join('L')}L${xOf(HI_HZ)},${yOf(0)}Z`);
    for (const { b, node } of points) {
      node.setAttribute('transform', `translate(${xOf(b.hz()).toFixed(1)},${yOf(pointDb(b)).toFixed(1)})`);
      node.setAttribute('aria-valuetext', describe(b));
      const flat = b.kind === 'cut' && labelHz(formatValue(path(b.freq!), num(b.freq!))) === null;
      node.classList.toggle('flat', flat);
    }
    if (active) readout.textContent = describe(active);
  };

  const show = (b: Band | null) => {
    active = b;
    for (const { b: pb, node } of points) node.classList.toggle('active', pb === b);
    readout.textContent = b ? describe(b) : hint;
  };

  function wirePoint(b: Band, node: SVGGElement) {
    const scale = () => W / g.getBoundingClientRect().width; // screen px -> viewBox units
    let drag: { x0: number; y0: number; px0: number; py0: number; moved: boolean; id: number } | null = null;

    node.addEventListener('pointerenter', () => !drag && show(b));
    node.addEventListener('pointerleave', () => !drag && document.activeElement !== node && show(null));
    node.addEventListener('focus', () => show(b));
    node.addEventListener('blur', () => !drag && show(null));
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      node.focus();
      node.setPointerCapture(e.pointerId);
      drag = { x0: e.clientX, y0: e.clientY, px0: xOf(b.hz()), py0: yOf(pointDb(b)), moved: false, id: e.pointerId };
      node.classList.add('dragging');
      e.preventDefault();
    });
    node.addEventListener('pointermove', (e) => {
      if (!drag || !node.hasPointerCapture(e.pointerId)) return;
      let dx = e.clientX - drag.x0;
      let dy = e.clientY - drag.y0;
      if (!drag.moved && Math.hypot(dx, dy) < DEAD_ZONE_PX) return;
      drag.moved = true;
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const k = scale();
      if (b.freq && b.hzs) {
        const raw = fractionalIndex(b.hzs, hzOf(drag.px0 + dx * k));
        const r = range(b.freq);
        store.set(path(b.freq), snap(raw, num(b.freq), r.min, r.max));
      }
      if (b.gain) {
        const raw = (T + PH / 2 - (drag.py0 + dy * k)) * dbPerUnit - num('level');
        const r = range(b.gain);
        store.set(path(b.gain), snap(raw, num(b.gain), r.min, r.max));
      }
    });
    const end = (e: PointerEvent) => {
      if (node.hasPointerCapture(e.pointerId)) node.releasePointerCapture(e.pointerId);
      node.classList.remove('dragging');
      drag = null;
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    node.addEventListener('dblclick', () => b.reset());
    node.addEventListener('keydown', (e) => {
      const step = (k: Key | undefined, d: number) => {
        if (!k) return false;
        const r = range(k);
        store.set(path(k), Math.min(r.max, Math.max(r.min, num(k) + d)));
        return true;
      };
      const handled =
        e.key === 'ArrowLeft' ? step(b.freq, -1)
        : e.key === 'ArrowRight' ? step(b.freq, 1)
        : e.key === 'ArrowUp' ? step(b.gain, 1)
        : e.key === 'ArrowDown' ? step(b.gain, -1)
        : e.key === 'PageUp' ? step(b.q, 1)
        : e.key === 'PageDown' ? step(b.q, -1)
        : false;
      if (handled) e.preventDefault();
    });
    if (b.q) {
      const q = b.q;
      onWheelSteps(node, (n) => {
        const r = range(q);
        store.set(path(q), Math.min(r.max, Math.max(r.min, num(q) + n)));
        show(b);
      });
    }
  }

  const resize = new ResizeObserver(() => {
    const w = Math.max(MIN_W, Math.round(g.getBoundingClientRect().width));
    if (!g.isConnected || w === W) return;
    W = w;
    PW = W - L - R;
    layout();
    draw();
  });
  resize.observe(g);
  const unwatch = KEYS.map((k) => store.watch(path(k), draw));
  bindLifetime(root, () => {
    unwatch.forEach((u) => u());
    resize.disconnect();
  });
  return root;
}
