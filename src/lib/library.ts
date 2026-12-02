/**
 * Patch library: patches stored on the computer, separate from the amp's
 * four TONE SETTING slots.
 *
 * A library patch holds the 18 blocks the amp's own editor works with
 * (channels, pre/post EQ, effects, front panel, tubes). The legacy duplicate
 * blocks are left out; the amp derives them itself.
 *
 * Files use BOSS Tone Studio's .tsl liveset format, so patches move freely
 * between this editor and the official one:
 *
 *   { name, formatRev: "0001", device: "NEXTONE SPECIAL",
 *     data: [[ { memo, paramSet: { "U_Temporary%<Block>": ["4E", "45", ...] } } ], []] }
 *
 * where each block is the raw bytes of that parameter block.
 */

import type { Nextone } from './device';
import { applyValues, type Progress } from './backup';
import { LEAVES, type LeafBlock, toRaw, type Value } from './params';
import { decodeRaw, encodeRaw, KIND_BYTES, toLinear } from './protocol';
import { fromRaw } from './params';

export const TSL_DEVICE = 'NEXTONE SPECIAL';
const TSL_PREFIX = 'U_Temporary%';

/** .tsl block name -> our leaf path under a patch block. */
export const LIBRARY_BLOCKS: [string, string][] = [
  ['Patch', 'common'],
  ['CleanCh', 'clean_ch'],
  ['LeadCh', 'lead_ch'],
  ['CleanChV2%PatchChPreEq', 'clean_v2.pre_eq'],
  ['CleanChV2%PatchChPostEq', 'clean_v2.post_eq'],
  ['CleanChV2%PatchChEffect', 'clean_v2.effect'],
  ['LeadChV2%PatchChPreEq', 'lead_v2.pre_eq'],
  ['LeadChV2%PatchChPostEq', 'lead_v2.post_eq'],
  ['LeadChV2%PatchChEffect', 'lead_v2.effect'],
  ['ChSpecial', 'ch_special'],
  ['Clean6V6', 'clean_tube_6v6'],
  ['Clean6L6', 'clean_tube_6l6'],
  ['CleanEL84', 'clean_tube_el84'],
  ['CleanEL34', 'clean_tube_el34'],
  ['Lead6V6', 'lead_tube_6v6'],
  ['Lead6L6', 'lead_tube_6l6'],
  ['LeadEL84', 'lead_tube_el84'],
  ['LeadEL34', 'lead_tube_el34'],
];

const leafFor = (rel: string): LeafBlock => {
  const leaf = LEAVES.get(`temporary.${rel}`);
  if (!leaf) throw new Error(`no block temporary.${rel}`);
  return leaf;
};

/** Every parameter key (relative to a patch block) a library patch holds. */
export const LIBRARY_KEYS: string[] = LIBRARY_BLOCKS.flatMap(([, rel]) => leafFor(rel).params.map((p) => `${rel}.${p.key}`));

export interface LibraryPatch {
  id: string;
  name: string;
  /** Display values keyed relative to a patch block, e.g. "ch_special.lead_bass". */
  values: Record<string, Value>;
  created: string;
  modified: string;
  /** Free-text note (stored as the .tsl memo). */
  memo?: string;
}

export class LibraryError extends Error {
  override name = 'LibraryError';
}

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const nameFrom = (values: Record<string, Value>) => String(values['common.name'] ?? '').trimEnd();

/** Make a library patch from a patch block's values (e.g. the amp's current sound). */
export function makePatch(values: Record<string, Value>, name?: string, memo = ''): LibraryPatch {
  const picked: Record<string, Value> = {};
  for (const k of LIBRARY_KEYS) {
    if (!(k in values)) throw new LibraryError(`missing setting ${k}`);
    picked[k] = values[k];
  }
  if (name !== undefined) picked['common.name'] = name.replace(/[^\x20-\x7d]/g, '').slice(0, 16).padEnd(16, ' ');
  const now = new Date().toISOString();
  return { id: newId(), name: nameFrom(picked), values: picked, created: now, modified: now, memo };
}

/** Rename: the name lives in the patch itself, so the amp shows it after loading. */
export function renamePatch(patch: LibraryPatch, name: string): LibraryPatch {
  const clean = name.replace(/[^\x20-\x7d]/g, '').slice(0, 16);
  return { ...patch, name: clean.trimEnd(), values: { ...patch.values, 'common.name': clean.padEnd(16, ' ') }, modified: new Date().toISOString() };
}

// ------------------------------------------------------------- .tsl files

const hex2 = (b: number) => b.toString(16).toUpperCase().padStart(2, '0');

export function toTslEntry(patch: LibraryPatch): { memo: string; paramSet: Record<string, string[]> } {
  const paramSet: Record<string, string[]> = {};
  for (const [tsl, rel] of LIBRARY_BLOCKS) {
    const leaf = leafFor(rel);
    const bytes = new Array<number>(leaf.size).fill(0);
    for (const p of leaf.params) {
      const v = patch.values[`${rel}.${p.key}`];
      encodeRaw(toRaw(p, v), p.kind).forEach((b, i) => (bytes[toLinear(p.offset) + i] = b));
    }
    paramSet[TSL_PREFIX + tsl] = bytes.map(hex2);
  }
  return { memo: patch.memo ?? '', paramSet };
}

/** Build a .tsl file (JSON text) holding `patches`. */
export function toTsl(patches: LibraryPatch[], name = 'library'): string {
  return JSON.stringify({ name, formatRev: '0001', device: TSL_DEVICE, data: [patches.map(toTslEntry), []] });
}

export interface TslImport {
  name: string;
  patches: LibraryPatch[];
  /** Patches that couldn't be read, with the reason. */
  skipped: string[];
}

/** Read a .tsl file. Throws LibraryError if it isn't one for this amp. */
export function parseTsl(text: string): TslImport {
  let data: { name?: unknown; device?: unknown; data?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    throw new LibraryError('This file is not valid JSON.');
  }
  if (!data || !Array.isArray(data.data)) throw new LibraryError('This is not a BOSS Tone Studio (.tsl) file.');
  if (data.device !== TSL_DEVICE) throw new LibraryError(`This .tsl file is for “${String(data.device)}”, not the ${TSL_DEVICE}.`);
  const out: TslImport = { name: String(data.name ?? ''), patches: [], skipped: [] };
  const entries = (data.data as unknown[]).flatMap((group) => (Array.isArray(group) ? group : []));
  entries.forEach((entry, i) => {
    try {
      const e = entry as { memo?: unknown; paramSet?: Record<string, unknown> };
      if (!e?.paramSet) throw new Error('no settings');
      const values: Record<string, Value> = {};
      for (const [tsl, rel] of LIBRARY_BLOCKS) {
        const leaf = leafFor(rel);
        const raw = e.paramSet[TSL_PREFIX + tsl];
        if (!Array.isArray(raw) || raw.length < leaf.size) throw new Error(`block ${tsl} missing or short`);
        const bytes = raw.map((h) => {
          const b = parseInt(String(h), 16);
          if (!(b >= 0 && b <= 0x7f)) throw new Error(`bad byte ${String(h)} in ${tsl}`);
          return b;
        });
        for (const p of leaf.params) {
          const start = toLinear(p.offset);
          const v = fromRaw(p, decodeRaw(bytes.slice(start, start + KIND_BYTES[p.kind]), p.kind));
          toRaw(p, v); // range check
          values[`${rel}.${p.key}`] = v;
        }
      }
      const memo = typeof e.memo === 'string' ? e.memo : '';
      out.patches.push(makePatch(values, undefined, memo.startsWith('{') ? '' : memo));
    } catch (err) {
      out.skipped.push(`patch ${i + 1}: ${(err as Error).message}`);
    }
  });
  return out;
}

// ------------------------------------------------------------- amp

/** Load a library patch into the amp's current sound (verified). */
export async function loadIntoAmp(amp: Nextone, patch: LibraryPatch, progress: Progress = () => {}): Promise<void> {
  await applyValues(amp, 'temporary', patch.values, `Loading “${patch.name}”`, progress);
}

/** Load a library patch and save it into TONE SETTING `slot` (verified). */
export async function writeToSlot(amp: Nextone, patch: LibraryPatch, slot: number, progress: Progress = () => {}): Promise<void> {
  await loadIntoAmp(amp, patch, progress);
  progress(`Writing to slot ${slot}`);
  await amp.writePatch(slot);
  const slotNow: Record<string, Value> = {};
  for (const [, rel] of LIBRARY_BLOCKS) {
    const leaf = LEAVES.get(`custom${slot + 1}.${rel}`)!;
    for (const [k, v] of Object.entries(await amp.readLeaf(leaf))) slotNow[`${rel}.${k}`] = v;
  }
  const bad = LIBRARY_KEYS.filter((k) => slotNow[k] !== patch.values[k]);
  if (bad.length) throw new LibraryError(`Slot ${slot} doesn't match after writing (${bad.slice(0, 5).join(', ')}).`);
}
