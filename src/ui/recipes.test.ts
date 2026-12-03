import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRecipe, RECIPE_FORMAT } from '../lib/recipe';
import { BUILTIN_RECIPES, RecipeBook, recipeMatches } from './recipes';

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
});
