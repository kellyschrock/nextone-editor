import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRecipe, RECIPE_FORMAT } from '../lib/recipe';
import { BUILTIN_RECIPES, RecipeBook, recipeKind, recipeMatches, searchRecipes } from './recipes';

const dir = new URL('../recipes/', import.meta.url);

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

const recipe = (name: string, extra: Record<string, unknown> = {}) =>
  parseRecipe(JSON.stringify({ format: RECIPE_FORMAT, version: 1, name, settings: { 'ch_special.lead_gain': 40 }, ...extra }));

describe('built-in recipes', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

  it.each(files)('%s is a valid recipe', (f) => {
    const r = parseRecipe(readFileSync(new URL(f, dir), 'utf8'), true);
    expect(r.notes, 'every recipe tells the player how to play it').not.toBe('');
    expect(r.name).toMatch(/in the style of/); // never suggests it is the artist's own
    // The BOOST knob picks the boost type on the amp: built-ins set the type, gain and level instead.
    expect(Object.keys(r.settings).filter((k) => /^ch_special\.(clean|lead)_boost$/.test(k))).toEqual([]);
  });

  it('all ship with the app', () => {
    expect(BUILTIN_RECIPES.length).toBe(files.length);
    expect(BUILTIN_RECIPES.every((r) => r.builtin)).toBe(true);
  });
});

describe('RecipeBook', () => {
  it('keeps recipes across restarts and removes them', () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const book = new RecipeBook(storage);
    book.add(recipe('One', { notes: 'n', tags: ['t'] }), recipe('Two'));
    const again = new RecipeBook(storage);
    expect(again.list().map((r) => [r.name, r.notes, r.tags, r.settings])).toEqual([
      ['One', 'n', ['t'], { 'ch_special.lead_gain': 40 }],
      ['Two', '', [], { 'ch_special.lead_gain': 40 }],
    ]);
    again.remove(again.list()[0].id);
    expect(new RecipeBook(storage).list().map((r) => r.name)).toEqual(['Two']);
  });

  it('put replaces a recipe with the same id, or adds it', () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const book = new RecipeBook(storage);
    const one = recipe('One');
    book.add(one);
    book.put({ ...one, notes: 'tuned' });
    book.put(recipe('Two'));
    expect(new RecipeBook(storage).list().map((r) => [r.name, r.notes])).toEqual([['One', 'tuned'], ['Two', '']]);
  });

  it('skips a stored recipe that no longer reads', () => {
    const storage = new MemoryStorage();
    storage.setItem('nextone-editor.recipes', JSON.stringify([{ format: RECIPE_FORMAT, version: 1, name: 'Bad', settings: { nope: 1 } }, JSON.parse(JSON.stringify({ format: RECIPE_FORMAT, version: 1, name: 'Good', settings: { 'ch_special.lead_gain': 3 } }))]));
    expect(new RecipeBook(storage as unknown as Storage).list().map((r) => r.name)).toEqual(['Good']);
  });
});

describe('recipe search', () => {
  const r = recipe('Sultans of Swing (in the style of Dire Straits)', { notes: 'Strat, fingers', tags: ['clean', 'knopfler'] });
  it('matches every word against name, notes and tags', () => {
    expect(recipeMatches(r, '')).toBe(true);
    expect(recipeMatches(r, 'knopfler sultans')).toBe(true);
    expect(recipeMatches(r, 'STRAT clean')).toBe(true);
    expect(recipeMatches(r, 'knopfler metal')).toBe(false);
  });

  it('ignores case, accents and punctuation', () => {
    const acdc = recipe('Back in Black (in the style of AC/DC)', { tags: ['hard rock'] });
    expect(recipeMatches(acdc, 'acdc')).toBe(true);
    expect(recipeMatches(acdc, 'AC/DC back')).toBe(true);
    expect(recipeMatches(recipe('Café (in the style of X)'), 'cafe')).toBe(true);
  });

  it('lists name and tag matches before matches only in the notes', () => {
    const inNotes = recipe('Brothers in Arms (in the style of Dire Straits)', { notes: 'a Strat-like clean' });
    const inName = recipe('Clean Strat (in the style of Someone)');
    expect(searchRecipes([inNotes, inName], 'strat').map((r) => r.name)).toEqual([inName.name, inNotes.name]);
  });
});

describe('the built-in library', () => {
  it.each([
    ['van halen', /Van Halen/],
    ['eruption', /Eruption/],
    ['knopfler sultans', /Sultans of Swing/],
    ['acdc', /AC\/DC/],
    ['surf', /in the style of/],
  ])('“%s” finds a recipe', (query, name) => {
    expect(searchRecipes(BUILTIN_RECIPES, query)[0]?.name).toMatch(name);
  });

  it.each([
    ["68 fender deluxe", /'68 Deluxe Reverb/],
    ['ac30', /AC30/],
    ['plexi', /Plexi/],
    ['recto', /Dual Rectifier/],
  ])('“%s” finds an amp recipe first', (query, name) => {
    const first = searchRecipes(BUILTIN_RECIPES, query)[0];
    expect(first?.name).toMatch(name);
    expect(recipeKind(first!)).toBe('amp');
  });

  it('sorts recipes into songs, amps and the user’s own', () => {
    const kinds = BUILTIN_RECIPES.map(recipeKind);
    expect(kinds.filter((k) => k === 'amp').length).toBeGreaterThanOrEqual(20);
    expect(kinds.filter((k) => k === 'song').length).toBeGreaterThanOrEqual(150);
    expect(kinds).not.toContain('mine');
    expect(recipeKind(recipe('Mine (in the style of Me)', { tags: ['amp'] }))).toBe('mine');
  });

  it('has no two recipes with the same name', () => {
    const names = BUILTIN_RECIPES.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
