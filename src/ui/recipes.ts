/**
 * Tone recipes: the RECIPES dialog. A recipe changes only the settings that
 * make a tone; the rest of the sound stays. Applying one is an ordinary edit:
 * Compare shows it, A/B plays the saved version, Undo takes it back.
 *
 * Built-in recipes ship as JSON files in src/recipes/; the user's own are
 * kept in local storage and can be exported and imported as files.
 */

import { describeSetting } from '../lib/describe';
import { formatValue } from '../lib/display';
import { type Channel, parseRecipe, type Recipe, recipeChanges, recipeFromSound, toRecipeFile, tweakedRecipe } from '../lib/recipe';
import { confirmDialog, modal } from './dialog';
import { downloadText } from './library';
import type { AmpStore } from './store';

const RECIPES_KEY = 'nextone-editor.recipes';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const safeFile = (name: string) => name.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-') || 'recipe';

/** Recipes shipped with the app. A broken file is left out (the tests check them all). */
export const BUILTIN_RECIPES: Recipe[] = Object.entries(import.meta.glob('../recipes/*.json', { eager: true, import: 'default' }))
  .sort(([a], [b]) => a.localeCompare(b))
  .flatMap(([file, data]) => {
    try {
      return [parseRecipe(data, true)];
    } catch (e) {
      console.warn(`Recipe ${file}: ${(e as Error).message}`);
      return [];
    }
  });

// ------------------------------------------------------------- storage

/** The user's own recipes, kept in local storage in file form. */
export class RecipeBook {
  private recipes: Recipe[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage = localStorage) {
    let stored: unknown[] = [];
    try {
      stored = JSON.parse(storage.getItem(RECIPES_KEY) ?? '[]');
    } catch {
      stored = [];
    }
    for (const data of Array.isArray(stored) ? stored : []) {
      try {
        this.recipes.push(parseRecipe(data));
      } catch (e) {
        console.warn(`Skipping a stored recipe: ${(e as Error).message}`);
      }
    }
  }

  list(): readonly Recipe[] {
    return this.recipes;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private save() {
    this.storage.setItem(RECIPES_KEY, JSON.stringify(this.recipes.map((r) => JSON.parse(toRecipeFile(r))))); // throws if storage is full
    for (const cb of this.listeners) cb();
  }

  add(...recipes: Recipe[]) {
    this.recipes = [...this.recipes, ...recipes];
    this.save();
  }

  /** Replace the recipe with the same id, or add it. */
  put(recipe: Recipe) {
    const i = this.recipes.findIndex((r) => r.id === recipe.id);
    this.recipes = i < 0 ? [...this.recipes, recipe] : this.recipes.map((r, j) => (j === i ? recipe : r));
    this.save();
  }

  remove(id: string) {
    this.recipes = this.recipes.filter((r) => r.id !== id);
    this.save();
  }
}

/** Lower case, accents and punctuation dropped: "AC/DC" and "acdc" both become "acdc". */
const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '');

const searchWords = (query: string) => fold(query).split(/\s+/).filter(Boolean);

/** Does the recipe match every word of the search text (name, notes or tags)? */
export function recipeMatches(recipe: Recipe, query: string): boolean {
  const hay = fold(`${recipe.name} ${recipe.notes} ${recipe.tags.join(' ')}`);
  return searchWords(query).every((w) => hay.includes(w));
}

/**
 * The recipes matching `query`, best first: those whose name and tags hold
 * every word come before those that match only through their notes.
 */
export function searchRecipes(recipes: readonly Recipe[], query: string): Recipe[] {
  const words = searchWords(query);
  const strong = (r: Recipe) => {
    const hay = fold(`${r.name} ${r.tags.join(' ')}`);
    return words.every((w) => hay.includes(w));
  };
  const found = recipes.filter((r) => recipeMatches(r, query));
  return [...found.filter(strong), ...found.filter((r) => !strong(r))];
}

/** Which list a recipe belongs to: the user's own, an amp ("a '68 Deluxe Reverb"), or a song. */
export type RecipeKind = 'mine' | 'amp' | 'song';
export const recipeKind = (r: Recipe): RecipeKind => (!r.builtin ? 'mine' : r.tags.includes('amp') ? 'amp' : 'song');

const KINDS: readonly { kind: RecipeKind | 'all'; label: string }[] = [
  { kind: 'all', label: 'ALL' },
  { kind: 'song', label: 'SONGS' },
  { kind: 'amp', label: 'AMPS' },
  { kind: 'mine', label: 'MINE' },
];

// ------------------------------------------------------------- dialogs

/** Ask for a recipe's name, notes, tags and channel. */
function saveDialog(currentChannel: Channel): Promise<{ name: string; notes: string; tags: string[]; channel: Channel } | null> {
  return modal(
    (close) => {
      const nameLabel = el('label', 'modal-field');
      const name = el('input', 'name-input');
      name.maxLength = 60;
      name.spellcheck = false;
      nameLabel.append(el('span', undefined, 'Recipe name'), name);

      const chLabel = el('div', 'modal-field');
      const chSeg = el('div', 'segmented');
      chSeg.setAttribute('role', 'radiogroup');
      let channel = currentChannel;
      const chButtons = (['clean', 'lead'] as const).map((c) => {
        const b = el('button', 'seg', c.toUpperCase());
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.addEventListener('click', () => {
          channel = c;
          refresh();
        });
        chSeg.append(b);
        return [c, b] as const;
      });
      chLabel.append(el('span', undefined, 'Channel (its settings go into the recipe)'), chSeg);

      const notesLabel = el('label', 'modal-field');
      const notes = el('textarea', 'note-input');
      notes.rows = 3;
      notes.placeholder = 'Guitar, pickup position, how to play it…';
      notesLabel.append(el('span', undefined, 'Notes (optional)'), notes);

      const tagsLabel = el('label', 'modal-field');
      const tags = el('input', 'note-input');
      tags.placeholder = 'clean, blues, 70s';
      tagsLabel.append(el('span', undefined, 'Tags (optional, comma separated)'), tags);

      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const ok = el('button', 'btn primary', 'Save');
      cancel.type = ok.type = 'button';
      const refresh = () => {
        ok.disabled = !name.value.trim();
        for (const [c, b] of chButtons) {
          b.classList.toggle('active', c === channel);
          b.setAttribute('aria-checked', String(c === channel));
        }
      };
      name.addEventListener('input', refresh);
      name.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !ok.disabled) ok.click();
      });
      cancel.addEventListener('click', () => close(null));
      ok.addEventListener('click', () =>
        close({ name: name.value.trim(), notes: notes.value.trim(), tags: tags.value.split(',').map((t) => t.trim()).filter(Boolean), channel }),
      );
      actions.append(cancel, ok);
      refresh();
      queueMicrotask(() => name.focus());
      return [nameLabel, chLabel, notesLabel, tagsLabel, actions];
    },
    { title: 'Save as recipe' },
  );
}

/** A recipe's notes and settings; settings the current sound already has are dimmed. */
function detailsDialog(store: AmpStore, book: RecipeBook, recipe: Recipe): Promise<void> {
  return modal<void>(
    (close) => {
      const current = store.temporarySnapshot();
      const changes = new Set(recipeChanges(current, recipe));
      const parts: HTMLElement[] = [];
      if (recipe.notes) parts.push(el('p', 'modal-text recipe-notes', recipe.notes));
      parts.push(
        el('p', 'modal-text', `${Object.keys(recipe.settings).length} settings, ${changes.size} different from the current sound.${recipe.builtin ? ' Built-in recipe.' : ''}`),
      );
      const table = el('div', 'compare-table recipe-settings');
      let section = '';
      for (const k of Object.keys(recipe.settings)) {
        const d = describeSetting(k);
        if (d.section !== section) {
          section = d.section;
          table.append(el('div', 'compare-section', section));
        }
        const row = el('div', 'recipe-setting');
        row.classList.toggle('same', !changes.has(k));
        row.append(
          el('span', 'recipe-setting-label', d.label),
          el('span', 'recipe-setting-value', formatValue(`temporary.${k}`, recipe.settings[k])),
          el('span', 'recipe-setting-now', changes.has(k) ? `now ${formatValue(`temporary.${k}`, current[k])}` : ''),
        );
        table.append(row);
      }
      parts.push(table);

      const actions = el('div', 'modal-actions');
      const exportBtn = el('button', 'btn', 'Export…');
      exportBtn.type = 'button';
      exportBtn.title = 'Save this recipe as a file to share or edit';
      exportBtn.addEventListener('click', () => downloadText(toRecipeFile(recipe), `${safeFile(recipe.name)}.recipe.json`));
      actions.append(exportBtn);
      if (!recipe.builtin) {
        const del = el('button', 'btn danger', 'Delete…');
        del.type = 'button';
        del.addEventListener('click', async () => {
          if (await confirmDialog(`Delete “${recipe.name}”?`, 'This removes the recipe from this computer. Export it first if you might want it back.', 'Delete')) {
            book.remove(recipe.id);
            close(null);
          }
        });
        actions.append(del);
      }
      actions.append(el('div', 'spacer'));
      const done = el('button', 'btn primary', 'Close');
      done.type = 'button';
      done.addEventListener('click', () => close(null));
      actions.append(done);
      parts.push(actions);
      return parts;
    },
    { title: recipe.name },
  ).then(() => undefined);
}

/** The RECIPES dialog: search, apply, undo, save the current sound, import. */
export function openRecipesDialog(store: AmpStore, book: RecipeBook): Promise<void> {
  return modal<void>(
    (close) => {
      const intro = el(
        'p',
        'modal-text recipe-intro',
        'A recipe sets only the settings that make a tone; the rest of your sound stays. It goes in as unsaved edits: COMPARE shows what changed, and Undo takes it back. Guitar and playing matter as much as the amp, so read the notes.',
      );
      const search = el('input', 'recipe-search');
      search.type = 'search';
      search.placeholder = 'Artist, song, amp or style: “van halen”, “deluxe reverb”, “blues”';
      search.setAttribute('aria-label', 'Search recipes');
      const count = el('span', 'recipe-count');
      const searchRow = el('div', 'recipe-search-row');
      searchRow.append(search, count);
      let kind: RecipeKind | 'all' = 'all';
      const kinds = el('div', 'segmented recipe-kinds');
      kinds.setAttribute('role', 'group');
      kinds.setAttribute('aria-label', 'Show');
      const kindBtns = KINDS.map((k) => {
        const b = el('button', 'seg', k.label);
        b.type = 'button';
        b.addEventListener('click', () => {
          kind = k.kind;
          render();
        });
        kinds.append(b);
        return { b, kind: k.kind };
      });
      const list = el('div', 'recipe-list');
      const status = el('p', 'modal-text recipe-status');
      status.setAttribute('role', 'status');
      const fileInput = el('input');
      fileInput.type = 'file';
      fileInput.accept = '.json,application/json';
      fileInput.multiple = true;
      fileInput.hidden = true;

      let busy = false;
      const say = (text: string, error = false) => {
        status.textContent = text;
        status.classList.toggle('modal-error', error);
      };

      const actions = el('div', 'modal-actions');
      const importBtn = el('button', 'btn', 'Import…');
      const saveBtn = el('button', 'btn', 'Save current as recipe…');
      const undoBtn = el('button', 'btn');
      const tweakBtn = el('button', 'btn', 'Save my tweaks');
      const done = el('button', 'btn primary', 'Close');
      for (const b of [importBtn, saveBtn, tweakBtn, undoBtn, done]) b.type = 'button';
      importBtn.title = 'Add recipes from .json files';
      saveBtn.title = 'Make a recipe from one channel of the sound you’re editing';
      actions.append(importBtn, saveBtn, el('div', 'spacer'), tweakBtn, undoBtn, done);

      const refreshUndo = () => {
        const name = store.undoableRecipe;
        undoBtn.hidden = name === null;
        undoBtn.textContent = name ? `Undo “${name}”` : '';
        undoBtn.disabled = busy;
        const t = store.recipeTweaks();
        tweakBtn.hidden = !t;
        tweakBtn.disabled = busy;
        if (t) {
          const mine = !t.recipe.builtin && book.list().some((r) => r.id === t.recipe.id);
          tweakBtn.title = mine
            ? `Update your recipe “${t.recipe.name}” with what you changed since applying it`
            : `Save “${t.recipe.name}” with what you changed since applying it, as your own recipe (MINE)`;
        }
      };

      const render = () => {
        list.replaceChildren();
        for (const k of kindBtns) {
          k.b.classList.toggle('active', k.kind === kind);
          k.b.setAttribute('aria-pressed', String(k.kind === kind));
        }
        const all = [...book.list(), ...BUILTIN_RECIPES].filter((r) => kind === 'all' || recipeKind(r) === kind);
        const shown = searchRecipes(all, search.value);
        count.textContent = search.value.trim() ? `${shown.length} of ${all.length}` : `${all.length} recipes`;
        if (!shown.length) {
          const empty = kind === 'mine' && !all.length;
          list.append(el('p', 'sidebar-hint', all.length ? 'No recipe matches.' : empty || kind === 'all' ? 'No recipes yet. “Save current as recipe” makes one from the sound you’re editing.' : 'None.'));
        }
        for (const recipe of shown) {
          const row = el('div', 'recipe-row');
          const info = el('button', 'recipe-info');
          info.type = 'button';
          info.title = 'Show the settings';
          const title = el('span', 'recipe-name', recipe.name);
          if (!recipe.builtin) title.append(el('span', 'recipe-mine', 'MINE'));
          info.append(title);
          if (recipe.notes) info.append(el('span', 'recipe-note', recipe.notes));
          if (recipe.tags.length) info.append(el('span', 'recipe-tags', recipe.tags.join(' · ')));
          info.addEventListener('click', () => void detailsDialog(store, book, recipe).then(render));
          const apply = el('button', 'btn small recipe-apply', 'Apply');
          apply.type = 'button';
          apply.disabled = busy;
          apply.addEventListener('click', async () => {
            busy = true;
            render();
            say(`Applying “${recipe.name}”…`);
            try {
              const n = await store.applyRecipe(recipe, (m) => say(`${m}…`));
              say(n ? `Applied “${recipe.name}”: ${n} setting${n === 1 ? '' : 's'} changed.` : `The sound already has every setting of “${recipe.name}”.`);
            } catch (e) {
              say(`Couldn’t apply “${recipe.name}”: ${(e as Error).message}`, true);
            } finally {
              busy = false;
              render();
            }
          });
          row.append(info, apply);
          list.append(row);
        }
        refreshUndo();
      };

      undoBtn.addEventListener('click', async () => {
        const name = store.undoableRecipe;
        busy = true;
        render();
        try {
          await store.undoRecipe((m) => say(`${m}…`));
          say(`Took back “${name}”.`);
        } catch (e) {
          say(`Couldn’t undo: ${(e as Error).message}`, true);
        } finally {
          busy = false;
          render();
        }
      });

      tweakBtn.addEventListener('click', () => {
        const t = store.recipeTweaks();
        if (!t) return;
        const mine = !t.recipe.builtin && book.list().some((r) => r.id === t.recipe.id);
        const recipe = tweakedRecipe(t.recipe, t.settings);
        try {
          book.put(recipe);
          // Further tweaks now go to the saved copy.
          store.recipeTweaked(recipe);
          say(mine ? `Updated “${recipe.name}” with your tweaks.` : `Saved your tweaks as your own “${recipe.name}” (MINE). Export it from its details to share it.`);
        } catch (e) {
          say(`Couldn’t save: ${(e as Error).message}`, true);
        }
        render();
      });

      saveBtn.addEventListener('click', async () => {
        const ch: Channel = store.getNumber('temporary.common.ch_select') === 1 ? 'lead' : 'clean';
        const r = await saveDialog(ch);
        if (!r) return;
        try {
          const recipe = recipeFromSound(await store.currentPatchValues(), r.channel, r.name, r.notes, r.tags);
          book.add(recipe);
          say(`Saved “${recipe.name}” (${r.channel.toUpperCase()} channel).`);
        } catch (e) {
          say(`Couldn’t save: ${(e as Error).message}`, true);
        }
      });

      importBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const files = [...(fileInput.files ?? [])];
        fileInput.value = '';
        const added: Recipe[] = [];
        const failed: string[] = [];
        for (const f of files) {
          try {
            added.push(parseRecipe(await f.text()));
          } catch (e) {
            failed.push(`${f.name}: ${(e as Error).message}`);
          }
        }
        if (added.length) book.add(...added);
        say(
          [added.length ? `Added ${added.map((r) => `“${r.name}”`).join(', ')}.` : '', failed.length ? `Couldn’t read ${failed.join('; ')}` : ''].filter(Boolean).join(' '),
          failed.length > 0,
        );
      });

      search.addEventListener('input', render);
      done.addEventListener('click', () => close(null));
      const offBook = book.onChange(render);
      const offRecipe = store.onRecipe(refreshUndo);
      const offDirty = store.onDirty(refreshUndo);
      const offSound = store.onSoundChange(refreshUndo);
      // Unsubscribe when the dialog goes away.
      queueMicrotask(() => {
        const dlg = list.closest('dialog');
        dlg?.addEventListener('close', () => {
          offBook();
          offRecipe();
          offDirty();
          offSound();
        });
        search.focus();
      });
      render();
      return [intro, searchRow, kinds, list, status, fileInput, actions];
    },
    { title: 'Tone recipes' },
  ).then(() => undefined);
}

