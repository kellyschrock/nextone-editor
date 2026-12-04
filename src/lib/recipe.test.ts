import { describe, expect, it } from 'vitest';
import { FakeAmp } from './fake-amp';
import { LIBRARY_KEYS } from './library';
import { displayFor } from './display';
import { getParam, type Value } from './params';
import { isChannelKey, parseRecipe, parseSetting, RECIPE_FORMAT, RECIPE_KEYS, recipeChanges, recipeFromSound, RecipeError, settingsToApply, settingsWithTweaks, settingText, toRecipeFile, tweakedRecipe } from './recipe';

const file = (settings: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: RECIPE_FORMAT, version: 1, name: 'Test', settings, ...extra });

describe('recipes', () => {
  it('reads settings written as shown text or as numbers', () => {
    const r = parseRecipe(
      file({
        'common.ch_select': 'LEAD',
        'ch_special.lead_gain': 65,
        'lead_ch.eq_low_gain': '+3 dB',
        'lead_ch.eq_lowmid_freq': '800Hz',
        'lead_v2.effect.reverb_type': 'spring',
        'lead_v2.effect.reverb_time': '2.5 s',
        'lead_v2.effect.delay_type': 'tape', // unambiguous prefix
        'lead_ch.boost_sw': 'ON',
        'lead_ch.boost_type': 'DISTORTION',
      }, { notes: 'Fingers.', tags: ['clean', 7] }),
    );
    expect(r.name).toBe('Test');
    expect(r.notes).toBe('Fingers.');
    expect(r.tags).toEqual(['clean']);
    expect(r.settings).toEqual({
      'common.ch_select': 1,
      'ch_special.lead_gain': 65,
      'lead_ch.eq_low_gain': 3,
      'lead_ch.eq_lowmid_freq': 16,
      'lead_v2.effect.reverb_type': 1,
      'lead_v2.effect.reverb_time': 24,
      'lead_v2.effect.delay_type': 2,
      'lead_ch.boost_sw': 1,
      'lead_ch.boost_type': 15,
    });
  });

  it('rejects unknown settings, bad values and out-of-range values with a reason', () => {
    const err = (settings: Record<string, unknown>) => {
      try {
        parseRecipe(file(settings));
      } catch (e) {
        expect(e).toBeInstanceOf(RecipeError);
        return (e as Error).message;
      }
      throw new Error('expected a RecipeError');
    };
    expect(err({ 'ch_special.lead_wah': 3 })).toMatch(/Unknown setting/);
    expect(err({ 'common.name': 'X' })).toMatch(/Unknown setting/); // a recipe never renames the patch
    expect(err({ 'lead_v2.effect.reverb_type': 'CAVE' })).toMatch(/can't read/);
    expect(err({ 'ch_special.lead_gain': 101 })).toMatch(/out of range/);
    expect(err({ 'lead_ch.eq_low_gain': '+30 dB' })).toMatch(/out of range/); // not quietly clamped to +20
    expect(err({ 'ch_special.lead_gain': 2.5 })).toMatch(/can't read/);
    expect(err({ 'lead_ch.boost_type': 11 })).toMatch(/the amp doesn't have DISTORTION/); // a boost type the amp ignores
    expect(err({ 'lead_ch.boost_type': "'60S FUZZ" })).toMatch(/can't read/);
    expect(err({})).toMatch(/no settings/);
    expect(() => parseRecipe('{')).toThrow(/not valid JSON/);
    expect(() => parseRecipe(JSON.stringify({ format: 'x' }))).toThrow(/not a Nextone Editor recipe/);
    expect(() => parseRecipe(file({ 'ch_special.lead_gain': 5 }, { name: ' ' }))).toThrow(/no name/);
  });

  it('writes every value so it reads back the same (text where unambiguous)', () => {
    for (const k of RECIPE_KEYS) {
      const p = getParam(`temporary.${k}`).param;
      const ignored = displayFor(`temporary.${k}`).unsupported;
      for (let v = p.min; v <= p.max; v++) if (!ignored?.has(v)) expect(parseSetting(k, settingText(k, v)), `${k} = ${v}`).toBe(v);
    }
    expect(settingText('lead_v2.effect.reverb_type', 2)).toBe('HALL');
    expect(settingText('lead_ch.boost_type', 15)).toBe('DISTORTION'); // the one the amp has (11 is ignored)
  });

  it('round-trips through a file', () => {
    const r = parseRecipe(file({ 'common.ch_select': 'CLEAN', 'clean_ch.eq_high_gain': '-4 dB', 'clean_v2.effect.delay_time': '380 ms' }, { notes: 'n', tags: ['a'] }));
    const again = parseRecipe(toRecipeFile(r));
    expect(again.settings).toEqual(r.settings);
    expect([again.name, again.notes, again.tags]).toEqual([r.name, r.notes, r.tags]);
    expect(JSON.parse(toRecipeFile(r)).settings['clean_ch.eq_high_gain']).toBe('-4 dB');
  });

  it('makes a recipe from one channel of the current sound', () => {
    const fake = new FakeAmp();
    const values: Record<string, Value> = {};
    for (const k of LIBRARY_KEYS) values[k] = fake.value(`temporary.${k}`);
    values['common.ch_select'] = 0;
    const r = recipeFromSound(values, 'lead', '  Lead tone ', 'notes');
    expect(r.name).toBe('Lead tone');
    expect(r.settings['common.ch_select']).toBe(1); // selects the recipe's channel
    expect('common.name' in r.settings).toBe(false);
    expect('ch_special.lead_vol' in r.settings).toBe(false); // loudness stays where the player set it
    expect('ch_special.lead_boost' in r.settings).toBe(false); // the knob would fight the boost type
    expect('lead_ch.boost_type' in r.settings).toBe(true);
    expect(Object.keys(r.settings).some((k) => k.includes('clean'))).toBe(false);
    for (const k of ['ch_special.lead_gain', 'lead_ch.eq_low_gain', 'lead_v2.effect.reverb_time', 'lead_tube_el34.sag', 'lead_v2.pre_eq.type']) {
      expect(RECIPE_KEYS.has(k), k).toBe(true);
      expect(k in r.settings, k).toBe(true);
    }
    expect(Object.keys(r.settings).every((k) => isChannelKey(k, 'lead'))).toBe(true);
  });

  it('lists what a recipe would change', () => {
    const r = parseRecipe(file({ 'ch_special.lead_gain': 70, 'ch_special.lead_bass': 50 }));
    expect(recipeChanges({ 'ch_special.lead_gain': 40, 'ch_special.lead_bass': 50 }, r)).toEqual(['ch_special.lead_gain']);
  });

  it('leaves out the BOOST knob when a boost type is given (on the amp the knob picks the type)', () => {
    const both = { 'lead_ch.boost_type': 6, 'ch_special.lead_boost': 70, 'ch_special.clean_boost': 40 };
    expect(settingsToApply(both)).toEqual({ 'lead_ch.boost_type': 6, 'ch_special.clean_boost': 40 });
    expect(both['ch_special.lead_boost']).toBe(70); // the recipe itself is unchanged
    const r = parseRecipe(file({ 'lead_ch.boost_type': 'OVER DRIVE', 'ch_special.lead_boost': 70 }));
    expect(recipeChanges({ 'lead_ch.boost_type': 0, 'ch_special.lead_boost': 10 }, r)).toEqual(['lead_ch.boost_type']);
  });

  describe('tweaks', () => {
    const fake = new FakeAmp();
    const after: Record<string, Value> = {};
    for (const k of LIBRARY_KEYS) after[k] = fake.value(`temporary.${k}`);
    const r = { ...parseRecipe(file({ 'common.ch_select': 'LEAD', 'ch_special.lead_gain': 60 }, { notes: 'Bridge pickup. Draft: not yet tuned by ear.', tags: ['metal', 'draft'] }), true) };

    it('adds what changed since applying, on the recipe’s channel only', () => {
      const now = { ...after, 'ch_special.lead_bass': 70, 'ch_special.clean_bass': 10, 'ch_special.lead_vol': 99, 'ch_special.lead_gain': 66 };
      expect(settingsWithTweaks(r, after, now)).toEqual({ 'common.ch_select': 1, 'ch_special.lead_gain': 66, 'ch_special.lead_bass': 70 });
      expect(settingsWithTweaks(r, after, { ...after, 'ch_special.lead_vol': 10 })).toBeNull(); // volume isn't a tweak
      expect(settingsWithTweaks(r, after, after)).toBeNull();
    });

    it('saves a whole EQ section when one of its settings was tweaked', () => {
      const s = settingsWithTweaks(r, after, { ...after, 'lead_v2.post_eq.peq_lowmid_gain': -2 })!;
      expect(s['lead_v2.post_eq.peq_lowmid_gain']).toBe(-2);
      const section = [...RECIPE_KEYS].filter((k) => k.startsWith('lead_v2.post_eq.'));
      expect(section.length).toBeGreaterThan(5);
      for (const k of section) expect(k in s, k).toBe(true);
      expect(Object.keys(s).some((k) => k.startsWith('lead_v2.pre_eq.'))).toBe(false);
    });

    it('makes the user’s own copy of a built-in, no longer a draft', () => {
      const t = tweakedRecipe(r, { 'ch_special.lead_gain': 66 });
      expect([t.name, t.notes, t.tags, t.builtin]).toEqual([r.name, 'Bridge pickup.', ['metal'], undefined]);
      expect(t.id).not.toBe(r.id);
      const own = { ...t };
      expect(tweakedRecipe(own, own.settings).id).toBe(own.id); // the user's own recipe is updated in place
    });
  });
});
