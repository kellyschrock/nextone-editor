/**
 * Amp-style controls bound to AmpStore parameters. Every control:
 * - shows the parameter's formatted value (display.ts)
 * - works with mouse, wheel and keyboard, and exposes ARIA slider semantics
 * - updates itself when the value changes elsewhere (e.g. a front-panel knob)
 */

import { displayFor, formatValue } from '../lib/display';
import { getParam } from '../lib/params';
import { DragFeel, WheelFeel, wheelPixels } from './knob-feel';
import type { AmpStore } from './store';

const SVG = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

interface Range {
  min: number;
  max: number;
}

function rangeOf(path: string): Range {
  const p = getParam(path).param;
  return { min: p.min, max: p.max };
}

const clamp = (r: Range, v: number) => Math.min(r.max, Math.max(r.min, Math.round(v)));

/** Unbind store watchers when the control leaves the DOM. */
export function bindLifetime(node: HTMLElement, unwatch: () => void) {
  const obs = new MutationObserver(() => {
    if (!node.isConnected) {
      unwatch();
      obs.disconnect();
    }
  });
  queueMicrotask(() => obs.observe(document.body, { childList: true, subtree: true }));
}

/** Shared numeric interaction: keyboard, wheel and ARIA for a focusable element. */
function numericInteraction(target: HTMLElement, store: AmpStore, path: string, label: string) {
  const r = rangeOf(path);
  const span = r.max - r.min;
  const page = Math.max(1, Math.round(span / 10));
  target.tabIndex = 0;
  target.setAttribute('role', 'slider');
  target.setAttribute('aria-label', label);
  target.setAttribute('aria-valuemin', String(r.min));
  target.setAttribute('aria-valuemax', String(r.max));

  const step = (d: number) => store.set(path, clamp(r, store.getNumber(path) + d));
  target.addEventListener('keydown', (e) => {
    const k = e.key;
    if (k === 'ArrowUp' || k === 'ArrowRight') step(1);
    else if (k === 'ArrowDown' || k === 'ArrowLeft') step(-1);
    else if (k === 'PageUp') step(page);
    else if (k === 'PageDown') step(-page);
    else if (k === 'Home') store.set(path, r.min);
    else if (k === 'End') store.set(path, r.max);
    else return;
    e.preventDefault();
  });
  const notchStep = Math.max(1, Math.round(span / 100));
  onWheelSteps(target, (n, e) => step(n * (e.shiftKey ? 1 : notchStep)));
  return {
    r,
    update(v: number) {
      target.setAttribute('aria-valuenow', String(v));
      target.setAttribute('aria-valuetext', formatValue(path, v));
    },
  };
}

/** Wheel events within this long after the page scrolled keep scrolling the page. */
const PAGE_SCROLL_MS = 400;
let lastPageScroll = -Infinity;
let watchingPageScroll = false;

/** Note when the wheel scrolls the page (anywhere but over a control), once for the whole app. */
function watchPageScroll() {
  if (watchingPageScroll) return;
  watchingPageScroll = true;
  document.addEventListener(
    'wheel',
    (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-wheel]')) lastPageScroll = e.timeStamp;
    },
    { capture: true, passive: true },
  );
}

/**
 * Call `cb` with wheel steps over `target` (one per notch; a trackpad's small deltas are collected). While the
 * page is scrolling past it, or when `active` says no, the wheel scrolls the page instead.
 */
export function onWheelSteps(target: HTMLElement | SVGElement, cb: (steps: number, e: WheelEvent) => void, active: () => boolean = () => true) {
  const wheel = new WheelFeel();
  target.dataset.wheel = '';
  watchPageScroll();
  target.addEventListener(
    'wheel',
    (ev) => {
      const e = ev as WheelEvent;
      if (!active() || e.timeStamp - lastPageScroll < PAGE_SCROLL_MS) {
        lastPageScroll = e.timeStamp;
        return;
      }
      e.preventDefault();
      const n = wheel.steps(...wheelPixels(e.deltaX, e.deltaY, e.deltaMode));
      if (n) cb(n, e);
    },
    { passive: false },
  );
}

/** Vertical drag on `target` changes the value (see knob-feel.ts for how it responds). */
function dragInteraction(target: Element, store: AmpStore, path: string, r: Range) {
  let feel: DragFeel | null = null;
  let lastY = 0;
  let lastT = 0;
  target.addEventListener('pointerdown', (ev) => {
    const e = ev as PointerEvent;
    if (e.button !== 0) return;
    (target as HTMLElement).focus?.();
    target.setPointerCapture(e.pointerId);
    feel = new DragFeel(r.min, r.max, store.getNumber(path));
    lastY = e.clientY;
    lastT = e.timeStamp;
    target.classList.add('dragging');
    e.preventDefault();
  });
  target.addEventListener('pointermove', (ev) => {
    const e = ev as PointerEvent;
    if (!feel || !target.hasPointerCapture(e.pointerId)) return;
    const v = feel.move(lastY - e.clientY, e.timeStamp - lastT, e.shiftKey);
    lastY = e.clientY;
    lastT = e.timeStamp;
    if (v !== null) store.set(path, v);
  });
  const end = (ev: Event) => {
    const e = ev as PointerEvent;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    target.classList.remove('dragging');
    feel = null;
  };
  target.addEventListener('pointerup', end);
  target.addEventListener('pointercancel', end);
}

/** Replace `readout` with a text input until Enter/Escape/blur. */
function inlineEdit(readout: HTMLElement, store: AmpStore, path: string) {
  const d = displayFor(path);
  const input = el('input', 'inline-edit');
  input.value = formatValue(path, store.get(path));
  input.setAttribute('aria-label', `${getParam(path).param.label} value`);
  readout.replaceWith(input);
  input.select();
  let done = false;
  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    if (commit) {
      const v = d.parse(input.value);
      if (v !== null) store.set(path, v);
    }
    input.replaceWith(readout);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
  input.focus();
}

// ------------------------------------------------------------- knob

export interface KnobOptions {
  label: string;
  size?: number;
  /** Show the value under the knob all the time (otherwise on hover/drag/focus). */
  showValue?: boolean;
}

const KNOB_SWEEP = 300; // degrees from min to max
const KNOB_START = -150;

/** Amp-style rotary knob: cream knurled cap on a dark skirt with tick marks. */
export function knob(store: AmpStore, path: string, opts: KnobOptions): HTMLElement {
  const size = opts.size ?? 64;
  const root = el('div', 'control knob' + (opts.showValue ? ' show-value' : ''));
  root.style.setProperty('--size', `${size}px`);

  const face = svg('svg', { viewBox: '-50 -50 100 100', width: size, height: size, class: 'knob-svg' });
  // Tick marks around the knob (11 positions, like a 0-10 scale).
  for (let i = 0; i <= 10; i++) {
    const a = ((KNOB_START + (KNOB_SWEEP * i) / 10) * Math.PI) / 180;
    const [s, c] = [Math.sin(a), -Math.cos(a)];
    face.append(svg('line', { x1: s * 44, y1: c * 44, x2: s * 49, y2: c * 49, class: 'knob-tick' + (i % 5 === 0 ? ' major' : '') }));
  }
  const rotor = svg('g', { class: 'knob-rotor' });
  // Knurled edge: a ring of small bumps around the cap.
  const bumps = 28;
  let d = '';
  for (let i = 0; i < bumps; i++) {
    const a0 = (i / bumps) * 2 * Math.PI;
    const a1 = ((i + 0.5) / bumps) * 2 * Math.PI;
    const [r0, r1] = [37, 39.5];
    d += `${i ? 'L' : 'M'}${(Math.sin(a0) * r1).toFixed(2)},${(-Math.cos(a0) * r1).toFixed(2)} `;
    d += `L${(Math.sin(a1) * r0).toFixed(2)},${(-Math.cos(a1) * r0).toFixed(2)} `;
  }
  rotor.append(
    svg('circle', { r: 41, class: 'knob-skirt' }),
    svg('path', { d: d + 'Z', class: 'knob-edge' }),
    svg('circle', { r: 33, class: 'knob-cap' }),
    svg('circle', { r: 33, class: 'knob-shine' }),
    svg('line', { x1: 0, y1: -14, x2: 0, y2: -32, class: 'knob-pointer' }),
  );
  face.append(rotor);

  const readout = el('div', 'knob-value');
  const label = el('div', 'control-label', opts.label);
  const dial = el('div', 'knob-dial');
  dial.append(face);
  root.append(dial, readout, label);

  const n = numericInteraction(dial, store, path, opts.label);
  dragInteraction(dial, store, path, n.r);
  dial.addEventListener('dblclick', () => inlineEdit(readout, store, path));
  readout.addEventListener('click', () => inlineEdit(readout, store, path));

  bindLifetime(
    root,
    store.watch(path, (v) => {
      const x = Number(v);
      const t = (x - n.r.min) / (n.r.max - n.r.min || 1);
      rotor.setAttribute('transform', `rotate(${KNOB_START + t * KNOB_SWEEP})`);
      readout.textContent = formatValue(path, x);
      n.update(x);
    }),
  );
  return root;
}

// ------------------------------------------------------------- arc dial

const ARC_SWEEP = 270;
const ARC_START = -135;

function arcPath(r: number, a0: number, a1: number): string {
  const p = (a: number) => {
    const rad = (a * Math.PI) / 180;
    return `${(Math.sin(rad) * r).toFixed(2)},${(-Math.cos(rad) * r).toFixed(2)}`;
  };
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${p(a0)} A${r},${r} 0 ${large} 1 ${p(a1)}`;
}

/**
 * Compact round dial with the value printed inside: an arc that fills from
 * the minimum (or from zero for signed values). Drag, wheel, keys, or
 * double-click to type. Used for EQ and effect parameters.
 */
export function dial(store: AmpStore, path: string, opts: { label: string; size?: number }): HTMLElement {
  const size = opts.size ?? 64;
  const root = el('div', 'control dial');
  root.style.setProperty('--size', `${size}px`);
  const face = el('div', 'dial-face');
  const g = svg('svg', { viewBox: '-50 -50 100 100', width: size, height: size, class: 'dial-svg' });
  const track = svg('path', { d: arcPath(42, ARC_START, ARC_START + ARC_SWEEP), class: 'dial-track' });
  const fill = svg('path', { d: '', class: 'dial-fill' });
  g.append(track, fill);
  const readout = el('div', 'dial-value');
  face.append(g, readout);
  root.append(face, el('div', 'control-label', opts.label));

  const n = numericInteraction(face, store, path, opts.label);
  dragInteraction(face, store, path, n.r);
  face.addEventListener('dblclick', () => inlineEdit(readout, store, path));
  const pos = (v: number) => ARC_START + ((v - n.r.min) / (n.r.max - n.r.min || 1)) * ARC_SWEEP;
  const origin = n.r.min < 0 && n.r.max > 0 ? pos(0) : ARC_START;

  bindLifetime(
    root,
    store.watch(path, (v) => {
      const x = Number(v);
      const a = pos(x);
      const [a0, a1] = a >= origin ? [origin, a] : [a, origin];
      fill.setAttribute('d', a1 - a0 < 0.5 ? '' : arcPath(42, a0, a1));
      const text = formatValue(path, x);
      // Put a unit on its own line, like "400" / "Hz".
      const m = text.match(/^(.*?)\s*(dB|Hz|kHz|ms|s)$/);
      readout.replaceChildren(...(m ? [el('span', 'dial-num', m[1]), el('span', 'dial-unit', m[2])] : [el('span', 'dial-num', text)]));
      readout.classList.toggle('long', text.length > 6 && !m);
      n.update(x);
    }),
  );
  return root;
}

/** Disable (gray out) `node` while `when(value)` is false for `path`. */
export function enableWhen(store: AmpStore, node: HTMLElement, path: string, when: (v: number) => boolean): HTMLElement {
  bindLifetime(
    node,
    store.watch(path, (v) => {
      const on = when(Number(v));
      node.classList.toggle('disabled', !on);
      node.inert = !on;
    }),
  );
  return node;
}

// ------------------------------------------------------------- selector knob

/** Pointer ("chicken head") knob for a few named positions, labels around it. */
export function selectorKnob(store: AmpStore, path: string, opts: { label: string; size?: number }): HTMLElement {
  const options = displayFor(path).options ?? [];
  const size = opts.size ?? 72;
  const root = el('div', 'control selector-knob');
  root.style.setProperty('--size', `${size}px`);
  const sweep = Math.min(270, 60 * (options.length - 1));
  const start = -sweep / 2;
  const angle = (i: number) => (options.length > 1 ? start + (sweep * i) / (options.length - 1) : 0);

  const wrap = el('div', 'selector-wrap');
  const face = svg('svg', { viewBox: '-50 -50 100 100', width: size, height: size, class: 'knob-svg' });
  const rotor = svg('g', { class: 'knob-rotor' });
  rotor.append(
    svg('circle', { r: 30, class: 'knob-skirt' }),
    svg('path', { d: 'M0,-44 C7,-30 12,-10 12,18 C12,30 -12,30 -12,18 C-12,-10 -7,-30 0,-44 Z', class: 'selector-head' }),
    svg('line', { x1: 0, y1: -40, x2: 0, y2: -14, class: 'knob-pointer' }),
  );
  face.append(rotor);
  wrap.append(face);
  const marks: HTMLElement[] = options.map((text, i) => {
    const m = el('button', 'selector-mark', text);
    m.type = 'button';
    m.tabIndex = -1;
    const a = (angle(i) * Math.PI) / 180;
    m.style.left = `calc(50% + ${Math.sin(a) * (size / 2 + 14)}px)`;
    m.style.top = `calc(50% - ${Math.cos(a) * (size / 2 + 10)}px)`;
    m.addEventListener('click', () => store.set(path, getParam(path).param.min + i));
    wrap.append(m);
    return m;
  });
  root.append(wrap, el('div', 'control-label', opts.label));

  const n = numericInteraction(wrap, store, path, opts.label);
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap || face.contains(e.target as Node)) {
      const v = store.getNumber(path);
      store.set(path, v >= n.r.max ? n.r.min : v + 1);
    }
  });
  bindLifetime(
    root,
    store.watch(path, (v) => {
      const i = Number(v) - n.r.min;
      rotor.setAttribute('transform', `rotate(${angle(i)})`);
      marks.forEach((m, j) => m.classList.toggle('active', j === i));
      n.update(Number(v));
    }),
  );
  return root;
}

// ------------------------------------------------------------- fader

/** Vertical fader, e.g. a graphic EQ band. */
export function fader(store: AmpStore, path: string, opts: { label: string; height?: number }): HTMLElement {
  const root = el('div', 'control fader');
  root.style.setProperty('--height', `${opts.height ?? 140}px`);
  const readout = el('div', 'fader-value');
  const track = el('div', 'fader-track');
  const center = el('div', 'fader-center');
  const fill = el('div', 'fader-fill');
  const cap = el('div', 'fader-cap');
  track.append(center, fill, cap);
  root.append(readout, track, el('div', 'control-label', opts.label));

  const n = numericInteraction(track, store, path, opts.label);
  const zero = Math.min(n.r.max, Math.max(n.r.min, 0));
  const pos = (v: number) => (v - n.r.min) / (n.r.max - n.r.min || 1);
  center.style.bottom = `${pos(zero) * 100}%`;
  center.hidden = zero === n.r.min;
  // Click/drag anywhere on the track sets the value directly.
  const fromPointer = (e: PointerEvent) => {
    const rect = track.getBoundingClientRect();
    const t = 1 - (e.clientY - rect.top) / rect.height;
    store.set(path, clamp(n.r, n.r.min + t * (n.r.max - n.r.min)));
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    track.focus();
    track.setPointerCapture(e.pointerId);
    fromPointer(e);
    e.preventDefault();
  });
  track.addEventListener('pointermove', (e) => {
    if (track.hasPointerCapture(e.pointerId)) fromPointer(e);
  });
  track.addEventListener('dblclick', () => store.set(path, zero));
  readout.addEventListener('click', () => inlineEdit(readout, store, path));

  bindLifetime(
    root,
    store.watch(path, (v) => {
      const x = Number(v);
      const [a, b] = [pos(Math.min(x, zero)), pos(Math.max(x, zero))];
      fill.style.bottom = `${a * 100}%`;
      fill.style.height = `${(b - a) * 100}%`;
      cap.style.bottom = `${pos(x) * 100}%`;
      readout.textContent = formatValue(path, x);
      n.update(x);
    }),
  );
  return root;
}

// ------------------------------------------------------------- switch

/** On/off button with an LED. */
export function toggle(store: AmpStore, path: string, opts: { label: string; color?: 'red' | 'green' | 'amber' }): HTMLElement {
  const root = el('button', `control toggle led-${opts.color ?? 'red'}`);
  root.type = 'button';
  root.setAttribute('role', 'switch');
  const led = el('span', 'led');
  root.append(led, el('span', 'toggle-label', opts.label));
  const r = rangeOf(path);
  root.addEventListener('click', () => store.set(path, store.getNumber(path) === r.max ? r.min : r.max));
  bindLifetime(
    root,
    store.watch(path, (v) => {
      const on = Number(v) === r.max;
      root.classList.toggle('on', on);
      root.setAttribute('aria-checked', String(on));
    }),
  );
  return root;
}

/** Round power button for a section header. */
export function powerButton(store: AmpStore, path: string, opts: { label: string }): HTMLElement {
  const b = el('button', 'power-btn');
  b.type = 'button';
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-label', `${opts.label} on/off`);
  b.innerHTML =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3v8" /><path d="M6.3 6.8a8 8 0 1 0 11.4 0" /></svg>';
  const r = rangeOf(path);
  b.addEventListener('click', () => store.set(path, store.getNumber(path) === r.max ? r.min : r.max));
  bindLifetime(
    b,
    store.watch(path, (v) => {
      const on = Number(v) === r.max;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }),
  );
  return b;
}

/** Round LED push button, as on the amp's front panel. */
export function ledButton(store: AmpStore, path: string, opts: { label: string; color?: 'red' | 'green' | 'amber' }): HTMLElement {
  const b = el('button', `led-btn led-${opts.color ?? 'red'}`);
  b.type = 'button';
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-label', opts.label);
  b.title = opts.label;
  const r = rangeOf(path);
  b.addEventListener('click', () => store.set(path, store.getNumber(path) === r.max ? r.min : r.max));
  bindLifetime(
    b,
    store.watch(path, (v) => {
      const on = Number(v) === r.max;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }),
  );
  return b;
}

// ------------------------------------------------------------- choice buttons

export interface Choice {
  label: string;
  /** Parameter values this choice sets; it shows as active when all of them match. */
  values: Record<string, number>;
}

/**
 * Row of buttons where each choice may set several parameters, e.g. a tone
 * stack that is a type plus a per-type variation. Arrow keys move the choice.
 */
export function choiceButtons(store: AmpStore, choices: Choice[], opts: { label: string }): HTMLElement {
  const root = el('div', 'control choices');
  root.setAttribute('role', 'radiogroup');
  root.setAttribute('aria-label', opts.label);
  const buttons = choices.map((c) => {
    const b = el('button', 'choice', c.label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => pick(c));
    root.append(b);
    return b;
  });
  const pick = (c: Choice) => {
    for (const [path, v] of Object.entries(c.values)) store.set(path, v);
  };
  const activeIndex = () => choices.findIndex((c) => Object.entries(c.values).every(([p, v]) => store.getNumber(p) === v));
  root.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = (Math.max(0, activeIndex()) + d + choices.length) % choices.length;
    pick(choices[i]);
    buttons[i].focus();
  });
  const refresh = () => {
    const a = activeIndex();
    buttons.forEach((b, i) => {
      b.classList.toggle('active', i === a);
      b.setAttribute('aria-checked', String(i === a));
      b.tabIndex = i === Math.max(0, a) ? 0 : -1;
    });
  };
  const paths = [...new Set(choices.flatMap((c) => Object.keys(c.values)))];
  const unwatch = paths.map((p) => store.watch(p, refresh));
  bindLifetime(root, () => unwatch.forEach((u) => u()));
  return root;
}

/** The four tone stacks: AMERICAN 1/2 and BRITISH 1/2 for a channel. */
export function toneStack(store: AmpStore, ch: 'clean' | 'lead'): HTMLElement {
  const s = `temporary.ch_special.${ch}`;
  const root = el('div', 'tone-stack');
  for (const [type, name] of [[0, 'american'], [1, 'british']] as const) {
    const group = el('div', 'tone-stack-group');
    const choices: Choice[] = [0, 1].map((variation) => ({
      label: String(variation + 1),
      values: { [`${s}_eq_type`]: type, [`${s}_eq_type_${name}`]: variation },
    }));
    group.append(el('span', 'tone-stack-label', name.toUpperCase()), choiceButtons(store, choices, { label: `${ch} ${name} tone stack` }));
    root.append(group);
  }
  return root;
}

// ------------------------------------------------------------- dropdown

/** Dropdown for named choices. */
export function select(store: AmpStore, path: string, opts: { label: string }): HTMLElement {
  const root = el('label', 'control select');
  const d = displayFor(path);
  const options = d.options ?? [];
  const min = getParam(path).param.min;
  const sel = el('select');
  options.forEach((text, i) => {
    if (d.unsupported?.has(min + i)) return; // the amp ignores these
    const o = el('option', undefined, text);
    o.value = String(min + i);
    sel.append(o);
  });
  sel.addEventListener('change', () => store.set(path, Number(sel.value)));
  root.append(el('span', 'control-label', opts.label), sel);
  bindLifetime(root, store.watch(path, (v) => (sel.value = String(v))));
  return root;
}

// ------------------------------------------------------------- value field

/** Editable value field with step buttons, for EQ and effect parameters. */
export function field(store: AmpStore, path: string, opts: { label: string }): HTMLElement {
  const root = el('div', 'control field');
  const d = displayFor(path);
  const box = el('div', 'field-box');
  const dec = el('button', 'field-step', '−');
  const inc = el('button', 'field-step', '+');
  const input = el('input', 'field-input');
  for (const b of [dec, inc]) {
    b.type = 'button';
    b.tabIndex = -1;
  }
  dec.setAttribute('aria-label', `Decrease ${opts.label}`);
  inc.setAttribute('aria-label', `Increase ${opts.label}`);
  box.append(dec, input, inc);
  root.append(el('span', 'control-label', opts.label), box);

  const r = rangeOf(path);
  const step = (delta: number) => store.set(path, clamp(r, store.getNumber(path) + delta));
  dec.addEventListener('click', () => step(-1));
  inc.addEventListener('click', () => step(1));
  input.setAttribute('aria-label', opts.label);
  const commit = () => {
    const v = d.parse(input.value);
    if (v !== null) store.set(path, v);
    input.value = formatValue(path, store.get(path)); // reformat (or revert bad input)
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      commit();
      input.select();
    } else if (e.key === 'ArrowUp') step(e.shiftKey ? 10 : 1);
    else if (e.key === 'ArrowDown') step(e.shiftKey ? -10 : -1);
    else if (e.key === 'Escape') input.value = formatValue(path, store.get(path));
    else return;
    e.preventDefault();
  });
  onWheelSteps(input, (n) => step(n), () => document.activeElement === input);
  input.addEventListener('focus', () => input.select());
  bindLifetime(
    root,
    store.watch(path, (v) => {
      if (document.activeElement !== input) input.value = formatValue(path, v);
      dec.disabled = Number(v) <= r.min;
      inc.disabled = Number(v) >= r.max;
    }),
  );
  return root;
}

// ------------------------------------------------------------- patch name

/** Patch name: 16 ASCII characters. */
export function nameField(store: AmpStore, path: string): HTMLElement {
  const input = el('input', 'name-field');
  input.maxLength = 16;
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Patch name');
  const commit = () => {
    const clean = input.value.replace(/[^\x20-\x7d]/g, '').slice(0, 16);
    store.set(path, clean.padEnd(16, ' '));
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  bindLifetime(
    input,
    store.watch(path, (v) => {
      if (document.activeElement !== input) input.value = String(v).trimEnd();
    }),
  );
  return input;
}
