/**
 * Tone recipes: a partial patch holding only the settings that make a tone,
 * plus notes for the player. Applying one changes just those settings in the
 * current sound, as ordinary unsaved edits.
 *
 * File format (JSON, meant to be readable and hand-editable):
 *
 *   { "format": "nextone-editor-recipe", "version": 1,
 *     "name": "Clean and bright", "notes": "Strat, pickup position 4...", "tags": ["clean"],
 *     "settings": { "common.ch_select": "CLEAN", "ch_special.clean_bass": 40,
 *                   "clean_ch.eq_low_gain": "+3 dB", "clean_v2.effect.reverb_type": "SPRING" } }
 *
 * Setting keys are relative to a patch (as in library patches). Values are the
 * text the editor shows ("SPRING", "+3 dB", "2.5 s") or plain display numbers.
 * Text is written wherever it reads back unambiguously.
 */

import { displayFor, formatValue } from './display';
import { LIBRARY_KEYS } from './library';
import { getParam, toRaw, type Value } from './params';

export const RECIPE_FORMAT = 'nextone-editor-recipe';

/** Settings a recipe may hold: everything in a library patch except its name. */
export const RECIPE_KEYS: ReadonlySet<string> = new Set(LIBRARY_KEYS.filter((k) => k !== 'common.name'));

export type Channel = 'clean' | 'lead';

export interface Recipe {
  id: string;
  name: string;
  notes: string;
  tags: string[];
  /** Display values keyed relative to a patch, e.g. "ch_special.lead_bass". */
  settings: Record<string, Value>;
  /** Shipped with the app (read-only), as opposed to made or imported by the user. */
  builtin?: boolean;
}

export class RecipeError extends Error {
  override name = 'RecipeError';
}

const firstNumber = (text: string) => {
  const m = text.replace(',', '.').match(/[-+]?\d*\.?\d+/);
  return m ? Number(m[0]) : null;
};

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Display value for `key` from a recipe file value (text or number). Throws RecipeError. */
export function parseSetting(key: string, raw: unknown): Value {
  if (!RECIPE_KEYS.has(key)) throw new RecipeError(`Unknown setting “${key}”.`);
  const path = `temporary.${key}`;
  const p = getParam(path).param;
  let v: number | null;
  if (typeof raw === 'number') v = raw;
  else if (typeof raw === 'string') v = displayFor(path).parse(raw);
  else throw new RecipeError(`${key}: expected text or a number.`);
  if (v === null || !Number.isInteger(v)) throw new RecipeError(`${key}: can't read “${String(raw)}”.`);
  if (displayFor(path).unsupported?.has(v)) throw new RecipeError(`${key}: the amp doesn't have ${formatValue(path, v)} (${v}).`);
  const outOfRange = () => new RecipeError(`${key}: ${String(raw)} is out of range (${formatValue(path, p.min)} to ${formatValue(path, p.max)}).`);
  try {
    toRaw(p, v);
  } catch {
    throw outOfRange();
  }
  // Typed numbers are clamped to the range: "+30 dB" would quietly become +20 dB. Treat that as a mistake.
  if (typeof raw === 'string' && !displayFor(path).options && (v === p.min || v === p.max)) {
    const written = firstNumber(raw);
    const shown = firstNumber(formatValue(path, v));
    if (written !== null && shown !== null && written !== shown) throw outOfRange();
  }
  return v;
}

/** The file form of a value: the shown text if it reads back as the same value, else the number. */
export function settingText(key: string, v: Value): Value {
  const path = `temporary.${key}`;
  if (typeof v !== 'number') return v;
  const text = formatValue(path, v);
  return displayFor(path).parse(text) === v ? text : v;
}

/** Read a recipe from file text or an already parsed object. Throws RecipeError with a readable reason. */
export function parseRecipe(input: string | unknown, builtin = false): Recipe {
  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch {
      throw new RecipeError('This file is not valid JSON.');
    }
  }
  const d = data as { format?: unknown; version?: unknown; name?: unknown; notes?: unknown; tags?: unknown; settings?: unknown };
  if (!d || d.format !== RECIPE_FORMAT) throw new RecipeError('This is not a Nextone Editor recipe.');
  if (d.version !== 1) throw new RecipeError(`Unsupported recipe version ${String(d.version)}.`);
  const name = typeof d.name === 'string' ? d.name.trim() : '';
  if (!name) throw new RecipeError('The recipe has no name.');
  if (!d.settings || typeof d.settings !== 'object' || Array.isArray(d.settings)) throw new RecipeError(`“${name}” has no settings.`);
  const settings: Record<string, Value> = {};
  for (const [k, raw] of Object.entries(d.settings as Record<string, unknown>)) {
    try {
      settings[k] = parseSetting(k, raw);
    } catch (e) {
      throw new RecipeError(`“${name}”: ${(e as Error).message}`);
    }
  }
  if (!Object.keys(settings).length) throw new RecipeError(`“${name}” has no settings.`);
  const tags = Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === 'string') : [];
  return { id: newId(), name, notes: typeof d.notes === 'string' ? d.notes : '', tags, settings, ...(builtin ? { builtin } : {}) };
}

/** The recipe as file text. */
export function toRecipeFile(recipe: Recipe): string {
  const settings: Record<string, Value> = {};
  for (const k of LIBRARY_KEYS) if (k in recipe.settings) settings[k] = settingText(k, recipe.settings[k]);
  return JSON.stringify({ format: RECIPE_FORMAT, version: 1, name: recipe.name, notes: recipe.notes, tags: recipe.tags, settings }, null, 2) + '\n';
}

/** Is `key` one of `ch`'s settings (or the channel selector)? */
export function isChannelKey(key: string, ch: Channel): boolean {
  if (key === 'common.ch_select') return true;
  return key.startsWith(`ch_special.${ch}_`) || key.startsWith(`${ch}_ch.`) || key.startsWith(`${ch}_v2.`) || key.startsWith(`${ch}_tube_`);
}

/**
 * A recipe from the current sound: every setting of channel `ch` (and the
 * channel selector set to it). The other channel, the patch name and the
 * channel volume are left out, so applying a recipe never jumps in loudness.
 * So is the BOOST knob: the boost type, gain and level already say what it does.
 */
export function recipeFromSound(values: Record<string, Value>, ch: Channel, name: string, notes = '', tags: string[] = []): Recipe {
  const settings: Record<string, Value> = {};
  for (const k of RECIPE_KEYS) {
    if (!isChannelKey(k, ch) || k === `ch_special.${ch}_vol` || k === `ch_special.${ch}_boost`) continue;
    if (!(k in values)) throw new RecipeError(`missing setting ${k}`);
    settings[k] = values[k];
  }
  settings['common.ch_select'] = ch === 'lead' ? 1 : 0;
  return { id: newId(), name: name.trim(), notes, tags, settings };
}

/**
 * The settings to write. The front-panel BOOST knob also picks the boost type
 * (and gain) on the amp, so writing both the knob and a type makes them
 * override each other ("did not take"). When a type is given, the knob is left
 * out: the type with its gain and level settings says it all.
 */
export function settingsToApply(settings: Record<string, Value>): Record<string, Value> {
  const out = { ...settings };
  for (const ch of ['clean', 'lead'] as const) if (`${ch}_ch.boost_type` in out) delete out[`ch_special.${ch}_boost`];
  return out;
}

/** Settings the recipe would change in `current`, in editor order. */
export function recipeChanges(current: Record<string, Value>, recipe: Recipe): string[] {
  const settings = settingsToApply(recipe.settings);
  return LIBRARY_KEYS.filter((k) => k in settings && current[k] !== settings[k]);
}
