/**
 * How each parameter is shown and typed: value labels, units and scaling.
 * Works on display values (see params.ts: raw = display + ofs).
 */

import { getParam, type Param } from './params';

export interface Display {
  /** Display value -> text, e.g. -4 -> "-4 dB", 2 -> "HALL". */
  format(value: number): string;
  /** Text typed by the user -> display value, or null if it doesn't parse. Result is clamped to range. */
  parse(text: string): number | null;
  /** Labels for selector parameters, indexed by (value - min). */
  options?: readonly string[];
  /** Selector values the amp ignores when written: still labelled, never offered or parsed. */
  unsupported?: ReadonlySet<number>;
}

// ------------------------------------------------------------- label lists

const OFF_ON = ['OFF', 'ON'];
const LOW_CUT = ['FLAT', '20Hz', '25Hz', '31.5Hz', '40Hz', '50Hz', '63Hz', '80Hz', '100Hz', '125Hz', '160Hz', '200Hz', '250Hz', '315Hz', '400Hz', '500Hz', '630Hz', '800Hz'];
const FREQ = [
  '20.0Hz', '25.0Hz', '31.5Hz', '40.0Hz', '50.0Hz', '63.0Hz', '80.0Hz', '100Hz', '125Hz', '160Hz', '200Hz', '250Hz', '315Hz', '400Hz',
  '500Hz', '630Hz', '800Hz', '1.00kHz', '1.25kHz', '1.60kHz', '2.00kHz', '2.50kHz', '3.15kHz', '4.00kHz', '5.00kHz', '6.30kHz', '8.00kHz', '10.0kHz',
];
const HIGH_CUT = ['630Hz', '800Hz', '1.00kHz', '1.25kHz', '1.60kHz', '2.00kHz', '2.50kHz', '3.15kHz', '4.00kHz', '5.00kHz', '6.30kHz', '8.00kHz', '10.0kHz', '12.5kHz', 'FLAT'];
const Q = ['0.5', '1', '2', '4', '8', '16'];
const BOOST_TYPES = [
  'CLEAN BOOST', 'MID BOOST', 'TREBLE BOOST', 'COMP', 'CRUNCH', 'BLUES DRIVE', 'OVER DRIVE', 'NATURAL OD', 'WARM OD', 'TURBO OD', 'CLASSIC DRIVE',
  'DISTORTION', 'FAT DS', 'DST+', 'GUV DS', 'DISTORTION', 'METAL ZONE', 'METAL DRIVE', "'60S FUZZ", 'VINTAGE BOOST', 'OCT BOOST',
];
/**
 * Boost types this amp ignores (the write is dropped and the old type stays; tested on the amp). The table is
 * shared with other models; only 11 types exist here. The first DISTORTION (11) is one of them, the real one is 15.
 */
export const BOOST_TYPES_IGNORED: ReadonlySet<number> = new Set([4, 7, 8, 9, 11, 12, 13, 14, 16, 18]);
export const TUBE_NAMES = ['6V6', '6L6', 'EL84', 'EL34'];

/** Selector labels by parameter key; a function gets the full path for keys whose labels depend on the block. */
const OPTIONS: Record<string, readonly string[] | ((path: string) => readonly string[])> = {
  tone_type: (path) => (path.includes('.clean_') ? ['BRIGHT 1', 'BRIGHT 2'] : ['FAT1', 'FAT2']),
  tube_select: TUBE_NAMES,
  ch_select: ['CLEAN', 'LEAD'],
  eq_position: (path) => (path.startsWith('system.') ? ['INPUT', 'OUTPUT'] : ['AMP IN', 'AMP OUT']),
  send_return_mode: ['SERIES', 'PARALLEL'],
  send_return_position: ['POST AMP', 'POST REV'],
  eq_type: ['PARAMETRIC', 'GRAPHIC'],
  type: ['PARAMETRIC', 'GRAPHIC'], // channel pre/post EQ
  line_out_air_feel: ['REC', 'LIVE', 'BLEND'],
  effect_type: ['DELAY', 'TREMOLO'],
  delay_type: ['SDE-3000', 'ANALOG', 'TAPE ECHO'],
  reverb_type: ['PLATE', 'SPRING', 'HALL'],
  delay_range: ['8kHz', '17kHz'],
  delay_feedback_phase: ['NORMAL', 'INV'],
  delay_effect_phase: ['NORMAL', 'INV'],
  clean_eq_type: ['AMERICAN', 'BRITISH'],
  lead_eq_type: ['AMERICAN', 'BRITISH'],
  clean_eq_type_american: ['1', '2'],
  clean_eq_type_british: ['1', '2'],
  lead_eq_type_american: ['1', '2'],
  lead_eq_type_british: ['1', '2'],
  tone_setting: ['PANEL', '1', '2', '3'],
  rx_channel: Array.from({ length: 16 }, (_, i) => String(i + 1)),
};

const OFF_ON_KEYS = new Set(['sw', 'custom_mode', 'usb_loopback', 'extra_headroom', 'amp_eq_mid_deep', 'delay_filter']);

// ------------------------------------------------------------- builders

const clamp = (p: Param, v: number) => Math.min(p.max, Math.max(p.min, v));
const signed = (v: number, s: string) => (v > 0 ? '+' : '') + s;
/** Pull the first number out of typed text ("-4dB" -> -4, "1.5 s" -> 1.5). */
const num = (text: string) => {
  const m = text.replace(',', '.').match(/[-+]?\d*\.?\d+/);
  return m ? Number(m[0]) : null;
};

function optionsDisplay(p: Param, options: readonly string[], unsupported?: ReadonlySet<number>): Display {
  const offered = options.map((o, j) => [o.toUpperCase(), p.min + j] as const).filter(([, v]) => !unsupported?.has(v));
  return {
    options,
    ...(unsupported ? { unsupported } : {}),
    format: (v) => options[v - p.min] ?? String(v),
    parse: (text) => {
      const t = text.trim().toUpperCase();
      const exact = offered.find(([o]) => o === t);
      if (exact) return exact[1];
      // Unambiguous prefix, e.g. "tape" -> TAPE ECHO
      const hits = offered.filter(([o]) => o.startsWith(t));
      return t && hits.length === 1 ? hits[0][1] : null;
    },
  };
}

function numberDisplay(p: Param, format: (v: number) => string, toValue: (n: number) => number = (n) => n): Display {
  return {
    format,
    parse: (text) => {
      const n = num(text);
      return n === null ? null : clamp(p, Math.round(toValue(n)));
    },
  };
}

function build(path: string, p: Param): Display {
  const key = path.slice(path.lastIndexOf('.') + 1);

  if (key === 'boost_type') return optionsDisplay(p, BOOST_TYPES, BOOST_TYPES_IGNORED);
  const opt = OPTIONS[key];
  if (opt) return optionsDisplay(p, typeof opt === 'function' ? opt(path) : opt);
  if (p.min === 0 && p.max === 1 && (key.endsWith('_sw') || OFF_ON_KEYS.has(key))) return optionsDisplay(p, OFF_ON);
  if (key.endsWith('low_cut') && p.max === 17) return optionsDisplay(p, LOW_CUT);
  if (key.endsWith('high_cut') && p.max === 14) return optionsDisplay(p, HIGH_CUT);
  if (key.endsWith('_freq') && p.max === 27) return optionsDisplay(p, FREQ);
  if (key.endsWith('_q') && p.max === 5) return optionsDisplay(p, Q);

  // Power-amp low/high cut: 0 means FLAT.
  if ((key === 'low_cut' || key === 'high_cut') && p.max === 100) {
    const d = numberDisplay(p, (v) => (v === 0 ? 'FLAT' : String(v)));
    return { ...d, parse: (t) => (/^\s*flat\s*$/i.test(t) ? 0 : d.parse(t)) };
  }
  // ±12 dB in half-dB steps (graphic EQ, power-amp EQ, tube EQ).
  if (p.ofs === 24 && p.min === -24) {
    return numberDisplay(p, (v) => signed(v, (v / 2).toFixed(1)) + ' dB', (n) => n * 2);
  }
  // Whole-dB gains (parametric EQ, input level).
  if (p.ofs === 20 && p.min === -20) return numberDisplay(p, (v) => signed(v, String(v)) + ' dB');
  if (key === 'reverb_time') return numberDisplay(p, (v) => ((v + 1) / 10).toFixed(1) + ' s', (n) => n * 10 - 1);
  if (key === 'delay_time' || key === 'tremolo_rate' || key === 'reverb_pre_delay') {
    return numberDisplay(p, (v) => `${v} ms`);
  }
  if (p.min < 0) return numberDisplay(p, (v) => signed(v, String(v)));
  return numberDisplay(p, String);
}

const cache = new Map<string, Display>();

/** Display rules for the parameter at `path`. */
export function displayFor(path: string): Display {
  let d = cache.get(path);
  if (!d) {
    d = build(path, getParam(path).param);
    cache.set(path, d);
  }
  return d;
}

/** Convenience: format a display value for `path`. */
export function formatValue(path: string, value: number | string): string {
  return typeof value === 'string' ? value.trimEnd() : displayFor(path).format(value);
}
