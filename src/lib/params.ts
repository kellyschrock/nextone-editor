/**
 * Parameter table for the BOSS Nextone Special.
 *
 * Offsets are written in wire form (four 7-bit bytes), exactly as they appear
 * on the SysEx bus; absolute addresses are computed by summing linear forms.
 *
 * A parameter's stored ("raw") value is its displayed value plus `ofs`
 * (e.g. EQ gains -20..+20 dB are stored as 0..40).
 */

import { KIND_BYTES, type Kind, toLinear } from './protocol';

export type Value = number | string;

export interface Param {
  readonly offset: number;
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly init: Value;
  readonly ofs: number;
  readonly kind: Kind;
}

export interface Block {
  readonly key: string;
  readonly offset: number;
  readonly items: readonly (Param | Block)[];
  /** false: the amp ignores RQ1 for this block (write-only). */
  readonly readable: boolean;
}

export const isParam = (x: Param | Block): x is Param => 'label' in x;

function P(offset: number, key: string, label: string, min: number, max: number, init: Value, ofs = 0, kind: Kind = 'int1'): Param {
  return { offset, key, label, min, max, init, ofs, kind };
}

function B(key: string, offset: number, items: readonly (Param | Block)[], readable = true): Block {
  return { key, offset, items, readable };
}

// ------------------------------------------------------------- value helpers

export function toRaw(p: Param, value: Value): Value {
  if (p.kind === 'ascii16') {
    const s = String(value);
    if (s.length > 16) throw new RangeError(`${p.key}: name longer than 16 characters`);
    for (const c of s) {
      const code = c.charCodeAt(0);
      if (code < p.min || code > p.max) throw new RangeError(`${p.key}: characters must be ASCII ${p.min}-${p.max}`);
    }
    return s.padEnd(16, ' ');
  }
  const v = Number(value);
  if (!Number.isInteger(v) || v < p.min || v > p.max) {
    throw new RangeError(`${p.key}: ${value} outside ${p.min}..${p.max}`);
  }
  return v + p.ofs;
}

export function fromRaw(p: Param, raw: Value): Value {
  return p.kind === 'ascii16' ? raw : Number(raw) - p.ofs;
}

export function inRange(p: Param, raw: Value): boolean {
  if (p.kind === 'ascii16') {
    return Array.from(String(raw)).every((c) => c.charCodeAt(0) >= p.min && c.charCodeAt(0) <= p.max);
  }
  const v = Number(raw) - p.ofs;
  return v >= p.min && v <= p.max;
}

// ------------------------------------------------------------- shared layouts

const eqGain = (offset: number, key: string, label: string) => P(offset, key, label, -20, 20, 0, 20);
const eq24 = (offset: number, key: string, label: string) => P(offset, key, label, -24, 24, 0, 24);

function geq(start: number, prefix = ''): Param[] {
  const bands = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
  const labels = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];
  return [
    ...bands.map((b, i) => eq24(start + i, `${prefix}geq_${b}`, `GEQ ${labels[i]}`)),
    eq24(start + 10, `${prefix}geq_level`, 'GEQ LEVEL'),
  ];
}

/** Low cut .. level: the 11-parameter parametric EQ layout used throughout. */
function peq(s: number, prefix = ''): Param[] {
  return [
    P(s + 0x0, `${prefix}low_cut`, 'LOW CUT', 0, 17, 0),
    eqGain(s + 0x1, `${prefix}low_gain`, 'LOW GAIN'),
    P(s + 0x2, `${prefix}lowmid_freq`, 'LOW-MID FREQ', 0, 27, 13),
    P(s + 0x3, `${prefix}lowmid_q`, 'LOW-MID Q', 0, 5, 1),
    eqGain(s + 0x4, `${prefix}lowmid_gain`, 'LOW-MID GAIN'),
    P(s + 0x5, `${prefix}highmid_freq`, 'HIGH-MID FREQ', 0, 27, 23),
    P(s + 0x6, `${prefix}highmid_q`, 'HIGH-MID Q', 0, 5, 1),
    eqGain(s + 0x7, `${prefix}highmid_gain`, 'HIGH-MID GAIN'),
    eqGain(s + 0x8, `${prefix}high_gain`, 'HIGH GAIN'),
    P(s + 0x9, `${prefix}high_cut`, 'HIGH CUT', 0, 14, 14),
    eqGain(s + 0xa, `${prefix}level`, 'LEVEL'),
  ];
}

// ------------------------------------------------------------- system

const SYSTEM_MAIN: Param[] = [
  P(0x00, 'custom_mode', 'CUSTOM MODE', 0, 1, 1),
  P(0x01, 'input_level', 'INPUT LEVEL', -20, 20, 0, 20),
  P(0x02, 'send_return_sw', 'SEND/RETURN SW', 0, 1, 1),
  P(0x03, 'send_return_mode', 'SEND/RETURN MODE', 0, 1, 0),
  P(0x04, 'send_level', 'SEND LEVEL', 0, 100, 50),
  P(0x05, 'return_level', 'RETURN LEVEL', 0, 100, 50),
  P(0x06, 'send_return_position', 'SEND/RETURN POSITION', 0, 1, 0),
  P(0x07, 'eq_sw', 'EQ SW', 0, 1, 0),
  ...peq(0x08, 'eq_'),
  P(0x13, 'eq_position', 'EQ POSITION', 0, 1, 1),
  P(0x14, 'line_out_air_feel', 'LINE OUT AIR FEEL', 0, 2, 0),
  P(0x15, 'usb1_in_level', 'USB1 IN LEVEL', 0, 100, 25),
  P(0x16, 'usb1_out_level', 'USB1 OUT LEVEL', 0, 100, 50),
  P(0x17, 'usb2_in_level', 'USB2 IN LEVEL', 0, 100, 50),
  P(0x18, 'usb2_out_level', 'USB2 OUT LEVEL', 0, 100, 50),
  P(0x19, 'usb_loopback', 'USB LOOPBACK', 0, 1, 0),
  P(0x1a, 'eq_type', 'EQ TYPE', 0, 1, 0),
  ...geq(0x1b),
];

const SYSTEM_SETUP: Param[] = [P(0x00, 'tone_setting', 'TONE SETTING', 0, 3, 0, 0, 'int2')];

const SYSTEM_MIDI: Param[] = [
  P(0x00, 'rx_channel', 'RX CHANNEL', 0, 15, 0),
  P(0x01, 'cc_ch_select', 'CC# CH SELECT', 1, 63, 16),
  P(0x02, 'cc_solo_sw', 'CC# SOLO SW', 1, 63, 17),
  P(0x03, 'cc_boost_sw', 'CC# BOOST SW', 1, 63, 18),
  P(0x04, 'cc_delay_sw', 'CC# DELAY SW', 1, 63, 19),
  P(0x05, 'cc_reverb_sw', 'CC# REVERB SW', 1, 63, 20),
  P(0x06, 'cc_send_return_sw', 'CC# SEND/RETURN SW', 1, 63, 21),
  P(0x07, 'cc_gafc_exp1', 'CC# GA-FC EXP1', 1, 63, 48),
  P(0x08, 'cc_gafc_exp2', 'CC# GA-FC EXP2', 1, 63, 49),
  P(0x09, 'pc_panel', 'PC# PANEL', 0, 127, 0),
  P(0x0a, 'pc_1', 'PC# CH1', 0, 127, 1),
  P(0x0b, 'pc_2', 'PC# CH2', 0, 127, 2),
  P(0x0c, 'pc_3', 'PC# CH3', 0, 127, 3),
];

export const SYSTEM = B('system', 0x00000000, [
  B('main', 0x00000000, SYSTEM_MAIN),
  // Selects the active TONE SETTING (custom slot 1-4). Verified 2026-12-02:
  // the amp never answers RQ1 here, so treat it as write-only.
  B('setup', 0x00010000, SYSTEM_SETUP, false),
  B('midi', 0x00020000, SYSTEM_MIDI),
]);

// ------------------------------------------------------------- patch

const PATCH_COMMON: Param[] = [
  P(0x00, 'name', 'PATCH NAME', 32, 125, 'NEXTONE', 0, 'ascii16'),
  P(0x10, 'ch_select', 'CH SELECT', 0, 1, 0),
];

const CHANNEL: Param[] = [
  P(0x00, 'boost_sw', 'BOOST SW', 0, 1, 0),
  P(0x01, 'boost_type', 'BOOST TYPE', 0, 20, 0),
  P(0x02, 'booster_gain', 'BOOSTER GAIN', 0, 120, 50),
  P(0x03, 'booster_level', 'BOOSTER LEVEL', 0, 100, 40),
  P(0x04, 'comp_sustain', 'COMP SUSTAIN', 0, 100, 60),
  P(0x05, 'comp_level', 'COMP LEVEL', 0, 100, 40),
  P(0x06, 'tone_sw', 'TONE SW', 0, 1, 0),
  P(0x07, 'tone_type', 'TONE TYPE', 0, 1, 0),
  P(0x08, 'tone_level', 'TONE LEVEL', 0, 100, 50),
  P(0x09, 'amp_eq_type', 'AMP EQ TYPE', 0, 3, 0),
  P(0x0a, 'amp_eq_mid_deep', 'MID DEEP', 0, 1, 0),
  P(0x0b, 'amp_eq_mid_shift', 'MID SHIFT', 0, 100, 50),
  P(0x0c, 'tube_select', 'TUBE SELECT', 0, 3, 1),
  P(0x0d, 'eq_sw', 'EQ SW', 0, 1, 0),
  ...peq(0x0e, 'eq_'),
  P(0x19, 'eq_position', 'EQ POSITION', 0, 1, 1),
  P(0x1a, 'ns_sw', 'NS SW', 0, 1, 0),
  P(0x1b, 'ns_threshold', 'NS THRESHOLD', 0, 100, 60),
  P(0x1c, 'ns_release', 'NS RELEASE', 0, 100, 80),
];

const POWER_AMP: Param[] = [
  P(0x00, 'low_cut', 'LOW CUT', 0, 100, 0),
  P(0x01, 'high_cut', 'HIGH CUT', 0, 100, 0),
  P(0x02, 'bias', 'BIAS', -50, 50, 7, 50),
  P(0x03, 'sag', 'SAG', -50, 50, 0, 50),
];

const KNOB: Param[] = [
  P(0x00, 'clean_vol', 'KNOB CLEAN VOL', 0, 127, 0),
  P(0x01, 'lead_gain', 'KNOB LEAD GAIN', 0, 127, 0),
  P(0x02, 'lead_vol', 'KNOB LEAD VOL', 0, 127, 0),
  P(0x03, 'bass', 'KNOB BASS', 0, 127, 0),
  P(0x04, 'middle', 'KNOB MIDDLE', 0, 127, 0),
  P(0x05, 'treble', 'KNOB TREBLE', 0, 127, 0),
  P(0x06, 'delay', 'KNOB DELAY', 0, 127, 0),
  P(0x07, 'reverb', 'KNOB REVERB', 0, 127, 0),
  P(0x08, 'presence', 'KNOB PRESENCE', 0, 127, 0),
];

function chSpecial(start: number, c: string, first: Param): Param[] {
  const C = c.toUpperCase();
  return [
    first,
    P(start + 0x1, `${c}_vol`, `${C} VOL`, 0, 100, 50),
    P(start + 0x2, `${c}_eq_type`, `${C} EQ TYPE`, 0, 1, 0),
    P(start + 0x3, `${c}_eq_type_american`, `${C} EQ TYPE AMERICAN`, 0, 1, 0),
    P(start + 0x4, `${c}_eq_type_british`, `${C} EQ TYPE BRITISH`, 0, 1, 0),
    P(start + 0x5, `${c}_bass`, `${C} BASS`, 0, 100, 50),
    P(start + 0x6, `${c}_middle`, `${C} MIDDLE`, 0, 100, 50),
    P(start + 0x7, `${c}_treble`, `${C} TREBLE`, 0, 100, 50),
    P(start + 0x8, `${c}_boost`, `${C} BOOST`, 0, 127, 64),
    P(start + 0x9, `${c}_delay`, `${C} DELAY`, 0, 127, 64),
    P(start + 0xa, `${c}_reverb`, `${C} REVERB`, 0, 127, 64),
    P(start + 0xb, `${c}_custom_bottom`, `${C} CUSTOM BOTTOM`, 0, 100, 0),
    P(start + 0xc, `${c}_custom_top`, `${C} CUSTOM TOP`, 0, 100, 0),
    P(start + 0xd, `${c}_presence`, `${C} PRESENCE`, 0, 100, 50),
    P(start + 0xe, `${c}_solo_sw`, `${C} SOLO SW`, 0, 1, 0),
    P(start + 0xf, `${c}_solo_level`, `${C} SOLO LEVEL`, 0, 100, 50),
  ];
}

const CH_SPECIAL: Param[] = [
  ...chSpecial(0x00, 'clean', P(0x00, 'extra_headroom', 'EXTRA HEADROOM', 0, 1, 0)),
  ...chSpecial(0x10, 'lead', P(0x10, 'lead_gain', 'LEAD GAIN', 0, 100, 50, 10)),
];

const CH_EQ: Param[] = [P(0x00, 'sw', 'EQ SW', 0, 1, 0), P(0x01, 'type', 'EQ TYPE', 0, 1, 0), ...peq(0x02, 'peq_'), ...geq(0x0d)];

const CH_EFFECT: Param[] = [
  P(0x00, 'effect_sw', 'EFFECT SW', 0, 1, 0),
  P(0x01, 'effect_type', 'EFFECT TYPE', 0, 1, 0),
  P(0x02, 'delay_type', 'DELAY TYPE', 0, 2, 1),
  P(0x03, 'delay_time', 'DELAY TIME', 1, 2000, 400, 0, 'int2'),
  P(0x05, 'delay_feedback', 'DELAY FEEDBACK', 0, 100, 22),
  P(0x06, 'delay_high_cut', 'DELAY HIGH CUT', 0, 14, 14),
  P(0x07, 'delay_level', 'DELAY EFFECT LEVEL', 0, 120, 50),
  P(0x08, 'delay_mod_rate', 'DELAY MOD RATE', 0, 100, 40),
  P(0x09, 'delay_mod_depth', 'DELAY MOD DEPTH', 0, 100, 55),
  P(0x0a, 'delay_range', 'DELAY RANGE', 0, 1, 1),
  P(0x0b, 'delay_filter', 'DELAY FILTER', 0, 1, 0),
  P(0x0c, 'delay_feedback_phase', 'DELAY FEEDBACK PHASE', 0, 1, 0),
  P(0x0d, 'delay_effect_phase', 'DELAY PHASE', 0, 1, 0),
  P(0x0e, 'delay_mod_sw', 'DELAY MOD SW', 0, 1, 0),
  P(0x0f, 'tremolo_wave_shape', 'TREMOLO WAVE SHAPE', 0, 100, 70),
  P(0x10, 'tremolo_rate', 'TREMOLO RATE', 20, 2000, 400, 0, 'int2'),
  P(0x12, 'tremolo_depth', 'TREMOLO DEPTH', 0, 100, 65),
  P(0x13, 'tremolo_level', 'TREMOLO LEVEL', 0, 100, 50),
  P(0x14, 'reverb_sw', 'REVERB SW', 0, 1, 0),
  P(0x15, 'reverb_type', 'REVERB TYPE', 0, 2, 0),
  P(0x16, 'reverb_time', 'REVERB TIME', 0, 99, 29),
  P(0x17, 'reverb_pre_delay', 'REVERB PRE DELAY', 0, 500, 10, 0, 'int2'),
  P(0x19, 'reverb_low_cut', 'REVERB LOW CUT', 0, 17, 14),
  P(0x1a, 'reverb_high_cut', 'REVERB HIGH CUT', 0, 14, 8),
  P(0x1b, 'reverb_density', 'REVERB DENSITY', 0, 10, 8),
  P(0x1c, 'reverb_level', 'REVERB EFFECT LEVEL', 0, 100, 35),
  P(0x1d, 'reverb_spring_sens', 'SPRING SENS', 0, 100, 5),
  P(0x1e, 'reverb_spring_color', 'SPRING COLOR', 0, 100, 100),
  P(0x1f, 'send_return_sw', 'SEND/RETURN SW', 0, 1, 1),
];

const POWER_AMP_EQ: Param[] = [
  P(0x00, 'sw', 'EQ SW', 0, 1, 0),
  eq24(0x01, 'low_gain', 'LOW GAIN'),
  P(0x02, 'lowmid_freq', 'LOW-MID FREQ', 0, 27, 13),
  P(0x03, 'lowmid_q', 'LOW-MID Q', 0, 5, 1),
  eq24(0x04, 'lowmid_gain', 'LOW-MID GAIN'),
  P(0x05, 'highmid_freq', 'HIGH-MID FREQ', 0, 27, 23),
  P(0x06, 'highmid_q', 'HIGH-MID Q', 0, 5, 1),
  eq24(0x07, 'highmid_gain', 'HIGH-MID GAIN'),
  eq24(0x08, 'high_gain', 'HIGH GAIN'),
  eq24(0x09, 'level', 'LEVEL'),
  P(0x0a, 'extra_headroom', 'EXTRA HEADROOM', 0, 1, 0),
];

const TUBE: Param[] = [
  P(0x00, 'bias', 'BIAS', 0, 100, 57),
  P(0x01, 'sag', 'SAG', -50, 50, 0, 50),
  P(0x02, 'eq_sw', 'EQ SW', 0, 1, 0),
  eq24(0x03, 'eq_low_gain', 'LOW GAIN'),
  P(0x04, 'eq_lowmid_freq', 'LOW-MID FREQ', 0, 27, 13),
  P(0x05, 'eq_lowmid_q', 'LOW-MID Q', 0, 5, 1),
  eq24(0x06, 'eq_lowmid_gain', 'LOW-MID GAIN'),
  P(0x07, 'eq_highmid_freq', 'HIGH-MID FREQ', 0, 27, 23),
  P(0x08, 'eq_highmid_q', 'HIGH-MID Q', 0, 5, 1),
  eq24(0x09, 'eq_highmid_gain', 'HIGH-MID GAIN'),
  eq24(0x0a, 'eq_high_gain', 'HIGH GAIN'),
  eq24(0x0b, 'eq_level', 'LEVEL'),
];

export const TUBES = ['6v6', '6l6', 'el84', 'el34'] as const;

const channelV2 = (key: string, offset: number) =>
  B(key, offset, [B('pre_eq', 0x00, CH_EQ), B('post_eq', 0x20, CH_EQ), B('effect', 0x40, CH_EFFECT)]);

const PATCH_ITEMS: Block[] = [
  B('common', 0x0000, PATCH_COMMON),
  B('clean_ch', 0x0020, CHANNEL),
  B('lead_ch', 0x0040, CHANNEL),
  ...TUBES.map((t, i) => B(`power_amp_${t}`, 0x0060 + 4 * i, POWER_AMP)),
  B('knob', 0x0200, KNOB),
  B('ch_special', 0x0210, CH_SPECIAL),
  channelV2('clean_v2', 0x0300),
  channelV2('lead_v2', 0x0400),
  ...TUBES.map((t, i) => B(`power_amp_eq_${t}`, 0x0500 + 0x10 * i, POWER_AMP_EQ)),
  ...TUBES.map((t, i) => B(`clean_tube_${t}`, 0x0600 + 0x10 * i, TUBE)),
  ...TUBES.map((t, i) => B(`lead_tube_${t}`, 0x0640 + 0x10 * i, TUBE)),
];

export const patchBlock = (key: string, offset: number) => B(key, offset, PATCH_ITEMS);

export const ROOT = B('', 0, [
  SYSTEM,
  ...[0, 1, 2, 3].map((i) => patchBlock(`custom${i + 1}`, 0x10000000 + 0x10000 * i)),
  patchBlock('temporary', 0x60000000),
]);

// ------------------------------------------------------------- lookup

export interface LeafBlock {
  readonly path: string;
  /** Linear address. */
  readonly addr: number;
  /** Bytes spanned (linear). */
  readonly size: number;
  readonly params: readonly Param[];
  readonly readable: boolean;
}

export interface ParamRef {
  readonly path: string;
  /** Linear address. */
  readonly addr: number;
  readonly param: Param;
  readonly readable: boolean;
}

function span(params: readonly Param[]): number {
  return Math.max(...params.map((p) => toLinear(p.offset) + KIND_BYTES[p.kind]));
}

export function* iterLeafBlocks(block: Block = ROOT, base = 0, prefix = ''): Generator<LeafBlock> {
  const addr = base + toLinear(block.offset);
  const path = prefix && block.key ? `${prefix}.${block.key}` : block.key || prefix;
  if (block.items.every(isParam)) {
    const params = block.items as readonly Param[];
    yield { path, addr, size: span(params), params, readable: block.readable };
    return;
  }
  for (const child of block.items) {
    if (isParam(child)) throw new Error(`mixed block ${path}`);
    yield* iterLeafBlocks(child, addr, path);
  }
}

export const LEAVES: ReadonlyMap<string, LeafBlock> = new Map(Array.from(iterLeafBlocks(), (l) => [l.path, l]));

export const PARAMS: ReadonlyMap<string, ParamRef> = new Map(
  Array.from(LEAVES.values()).flatMap((leaf) =>
    leaf.params.map((p): [string, ParamRef] => {
      const path = `${leaf.path}.${p.key}`;
      return [path, { path, addr: leaf.addr + toLinear(p.offset), param: p, readable: leaf.readable }];
    }),
  ),
);

/** Parameters by their (linear) first byte address. */
export const PARAMS_BY_ADDR: ReadonlyMap<number, ParamRef> = new Map(Array.from(PARAMS.values(), (r) => [r.addr, r]));

/** Leaf blocks whose path equals or starts with `prefix.`. */
export function findLeaves(prefix = '', readableOnly = false): LeafBlock[] {
  const out = Array.from(LEAVES.values()).filter(
    (l) => !prefix || l.path === prefix || l.path.startsWith(prefix + '.'),
  );
  if (out.length === 0) throw new Error(`no block matches ${JSON.stringify(prefix)}`);
  return readableOnly ? out.filter((l) => l.readable) : out;
}

export function getParam(path: string): ParamRef {
  const ref = PARAMS.get(path);
  if (!ref) throw new Error(`unknown parameter ${JSON.stringify(path)}`);
  return ref;
}
