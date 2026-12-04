/**
 * Patch library in the sidebar: patches saved on this computer.
 *
 * Click a patch to load it into the current sound (asks first if there are
 * unsaved changes). The ⋯ button offers write-to-slot, rename, duplicate,
 * export and delete. Files are BOSS Tone Studio .tsl, so they work with the
 * official editor too.
 */

import { type LibraryPatch, makePatch, parseTsl, renamePatch, toTsl } from '../lib/library';
import { confirmDialog, modal } from './dialog';
import { SLOT_LABELS, SLOTS, slotNamePath, type AmpStore } from './store';

const LIBRARY_KEY = 'nextone-editor.library';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

// ------------------------------------------------------------- storage

/** The library, kept in the app's local storage. */
export class PatchLibrary {
  private patches: LibraryPatch[];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage = localStorage) {
    try {
      this.patches = JSON.parse(storage.getItem(LIBRARY_KEY) ?? '[]');
    } catch {
      this.patches = [];
    }
  }

  list(): readonly LibraryPatch[] {
    return this.patches;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private save() {
    this.storage.setItem(LIBRARY_KEY, JSON.stringify(this.patches)); // throws if storage is full
    for (const cb of this.listeners) cb();
  }

  add(...patches: LibraryPatch[]) {
    this.patches = [...this.patches, ...patches];
    this.save();
  }

  update(patch: LibraryPatch) {
    this.patches = this.patches.map((p) => (p.id === patch.id ? patch : p));
    this.save();
  }

  remove(id: string) {
    this.patches = this.patches.filter((p) => p.id !== id);
    this.save();
  }
}

export function downloadText(text: string, filename: string) {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const safeFile = (name: string) => name.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-') || 'patch';

// ------------------------------------------------------------- dialogs

/** A dialog with a progress line that runs `task`, then shows its result. */
function runWithProgress(title: string, task: (progress: (m: string) => void) => Promise<string>): Promise<void> {
  return modal<void>(
    (close) => {
      const text = el('p', 'modal-text', 'Working…');
      const actions = el('div', 'modal-actions');
      const ok = el('button', 'btn primary', 'Close');
      ok.type = 'button';
      ok.disabled = true;
      ok.addEventListener('click', () => close(undefined));
      actions.append(ok);
      task((m) => (text.textContent = `${m}…`))
        .then((msg) => (text.textContent = msg))
        .catch((e) => {
          text.textContent = (e as Error).message;
          text.className = 'modal-error';
        })
        .finally(() => {
          ok.disabled = false;
          ok.focus();
        });
      return [text, actions];
    },
    { title },
  ).then(() => undefined);
}

/** Ask for a name (and optional note). */
function nameDialog(title: string, okLabel: string, name: string, memo?: string): Promise<{ name: string; memo: string } | null> {
  return modal<{ name: string; memo: string }>(
    (close) => {
      const nameLabel = el('label', 'modal-field');
      const input = el('input', 'name-input');
      input.maxLength = 16;
      input.spellcheck = false;
      input.value = name.trimEnd();
      nameLabel.append(el('span', undefined, 'Patch name (16 characters)'), input);
      const noteLabel = el('label', 'modal-field');
      const note = el('textarea', 'note-input');
      note.rows = 2;
      note.value = memo ?? '';
      noteLabel.append(el('span', undefined, 'Note (optional)'), note);
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const ok = el('button', 'btn primary', okLabel);
      cancel.type = ok.type = 'button';
      const clean = () => input.value.replace(/[^\x20-\x7d]/g, '').slice(0, 16);
      const refresh = () => (ok.disabled = !clean().trim());
      input.addEventListener('input', refresh);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !ok.disabled) ok.click();
      });
      cancel.addEventListener('click', () => close(null));
      ok.addEventListener('click', () => close({ name: clean(), memo: note.value }));
      actions.append(cancel, ok);
      refresh();
      queueMicrotask(() => input.select());
      return [nameLabel, ...(memo !== undefined ? [noteLabel] : []), actions];
    },
    { title },
  );
}

/** Choose a TONE SETTING slot to write a library patch into. */
function slotDialog(store: AmpStore, patch: LibraryPatch): Promise<number | null> {
  return modal<number>(
    (close) => {
      let target: number | null = null;
      const list = el('div', 'slot-choices');
      list.setAttribute('role', 'radiogroup');
      const warning = el('p', 'modal-text', 'Pick the TONE SETTING to save into.');
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const ok = el('button', 'btn primary', 'Write');
      cancel.type = ok.type = 'button';
      ok.disabled = true;
      const radios = SLOTS.map((slot) => {
        const b = el('button', 'slot-choice');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        const current = String(store.get(slotNamePath(slot))).trimEnd();
        b.append(el('span', 'slot-label', SLOT_LABELS[slot]), el('span', 'slot-name', current));
        b.addEventListener('click', () => {
          target = slot;
          radios.forEach((r, i) => {
            r.classList.toggle('active', i === slot);
            r.setAttribute('aria-checked', String(i === slot));
          });
          warning.textContent = `This replaces “${current}” in TONE SETTING ${SLOT_LABELS[slot]} with “${patch.name}”, and loads it as the current sound.`;
          ok.disabled = false;
        });
        list.append(b);
        return b;
      });
      cancel.addEventListener('click', () => close(null));
      ok.addEventListener('click', () => close(target));
      actions.append(cancel, ok);
      return [el('div', 'modal-subtitle', `Write “${patch.name}” to TONE SETTING`), list, warning, actions];
    },
    { title: 'Write to TONE SETTING' },
  );
}

/** Load a patch, asking first if that would throw away unsaved changes. */
async function loadPatch(store: AmpStore, patch: LibraryPatch): Promise<boolean> {
  if (store.dirty) {
    const ok = await confirmDialog(
      `Load “${patch.name}”?`,
      'The current sound has changes that aren’t saved to a slot or the library. Loading this patch replaces them.',
      'Load',
    );
    if (!ok) return false;
  }
  try {
    await store.loadLibraryPatch(patch);
    return true;
  } catch (e) {
    await runWithProgress('Load failed', async () => {
      throw e;
    });
    return false;
  }
}

/** The ⋯ actions for one patch. */
function patchActions(store: AmpStore, lib: PatchLibrary, patch: LibraryPatch): Promise<void> {
  type Action = 'slot' | 'rename' | 'duplicate' | 'export' | 'delete';
  return modal<Action>(
    (close) => {
      const connected = store.status.state === 'connected';
      const info = el('p', 'modal-text', `Saved ${fmtDate(patch.created)}${patch.modified !== patch.created ? `, changed ${fmtDate(patch.modified)}` : ''}.${patch.memo ? ` ${patch.memo}` : ''}`);
      const grid = el('div', 'action-grid');
      const add = (label: string, action: Action, disabled = false, danger = false) => {
        const b = el('button', `btn${danger ? ' danger' : ''}`, label);
        b.type = 'button';
        b.disabled = disabled;
        b.addEventListener('click', () => close(action));
        grid.append(b);
      };
      add('Write to TONE SETTING…', 'slot', !connected);
      add('Rename…', 'rename');
      add('Duplicate', 'duplicate');
      add('Export .tsl', 'export');
      add('Delete…', 'delete', false, true);
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Close');
      cancel.type = 'button';
      cancel.addEventListener('click', () => close(null));
      actions.append(cancel);
      return [info, grid, actions];
    },
    { title: patch.name },
  ).then(async (action) => {
    if (action === 'slot') {
      const slot = await slotDialog(store, patch);
      if (slot === null) return;
      await runWithProgress('Write to TONE SETTING', async (p) => {
        await store.writeLibraryPatch(patch, slot, p);
        return `“${patch.name}” is saved in TONE SETTING ${SLOT_LABELS[slot]} and verified.`;
      });
    } else if (action === 'rename') {
      const r = await nameDialog('Rename patch', 'Rename', patch.name, patch.memo ?? '');
      if (r) lib.update({ ...renamePatch(patch, r.name), memo: r.memo });
    } else if (action === 'duplicate') {
      lib.add({ ...renamePatch(patch, `${patch.name.slice(0, 13)} 2`), id: makePatch(patch.values).id, created: new Date().toISOString() });
    } else if (action === 'export') {
      downloadText(toTsl([patch], patch.name), `${safeFile(patch.name)}.tsl`);
    } else if (action === 'delete') {
      if (await confirmDialog(`Delete “${patch.name}”?`, 'This removes it from the library on this computer. Export it first if you might want it back.', 'Delete')) {
        lib.remove(patch.id);
      }
    }
  });
}

// ------------------------------------------------------------- sidebar section

export function librarySection(store: AmpStore, lib: PatchLibrary): HTMLElement {
  const section = el('section', 'library');
  const head = el('div', 'library-head');
  head.append(el('h2', 'sidebar-title', 'LIBRARY'));
  const tools = el('div', 'library-tools');
  const saveBtn = el('button', 'btn small', 'Save current');
  const importBtn = el('button', 'btn small', 'Import');
  const exportBtn = el('button', 'btn small', 'Export');
  for (const b of [saveBtn, importBtn, exportBtn]) b.type = 'button';
  saveBtn.title = 'Save the current sound into the library';
  importBtn.title = 'Add patches from a .tsl file (BOSS Tone Studio or this editor)';
  exportBtn.title = 'Save the whole library as a .tsl file';
  tools.append(saveBtn, importBtn, exportBtn);
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = '.tsl,.json,application/json';
  fileInput.hidden = true;

  const list = el('div', 'library-list');
  const empty = el('p', 'sidebar-hint', 'No saved patches yet. “Save current” stores the sound you’re editing; “Import” reads .tsl files from BOSS Tone Studio.');
  let activeId: string | null = null;

  const render = () => {
    list.replaceChildren();
    const patches = lib.list();
    empty.hidden = patches.length > 0;
    exportBtn.disabled = patches.length === 0;
    for (const patch of patches) {
      const row = el('div', 'library-row');
      row.classList.toggle('active', patch.id === activeId);
      const main = el('button', 'library-load');
      main.type = 'button';
      main.title = patch.memo ? `${patch.name}: ${patch.memo}` : `Load “${patch.name}”`;
      main.append(el('span', 'slot-name', patch.name || '(no name)'), el('span', 'library-date', fmtDate(patch.modified)));
      main.addEventListener('click', async () => {
        row.classList.add('busy');
        if (await loadPatch(store, patch)) {
          activeId = patch.id;
          render();
        }
        row.classList.remove('busy');
      });
      const more = el('button', 'library-more', '⋯');
      more.type = 'button';
      more.setAttribute('aria-label', `Actions for ${patch.name}`);
      more.addEventListener('click', () => void patchActions(store, lib, patch));
      row.append(main, more);
      list.append(row);
    }
  };

  saveBtn.addEventListener('click', async () => {
    const values = await store.currentPatchValues();
    const r = await nameDialog('Save to library', 'Save', String(values['common.name'] ?? ''), '');
    if (!r) return;
    const patch = makePatch(values, r.name, r.memo);
    try {
      lib.add(patch);
      // The current sound now carries the name it was saved under, as WRITE does.
      store.set('temporary.common.name', patch.values['common.name']);
      store.markSaved({ label: `library patch “${patch.name}”`, values: { ...patch.values } });
      activeId = patch.id;
      render();
    } catch (e) {
      await runWithProgress('Save failed', async () => {
        throw new Error(`Couldn’t save: ${(e as Error).message}`);
      });
    }
  });
  importBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (!f) return;
    await runWithProgress('Import', async () => {
      const r = parseTsl(await f.text());
      if (r.patches.length) lib.add(...r.patches);
      return `Added ${r.patches.length} patch${r.patches.length === 1 ? '' : 'es'} from “${f.name}”.${r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.join('; ')}.` : ''}`;
    });
  });
  exportBtn.addEventListener('click', () => downloadText(toTsl([...lib.list()], 'library'), `nextone-library-${new Date().toISOString().slice(0, 10)}.tsl`));

  // Editing the sound means it no longer matches the loaded library patch.
  store.onDirty((d) => {
    if (d && activeId) {
      activeId = null;
      render();
    }
  });
  lib.onChange(render);
  render();
  section.append(head, tools, fileInput, list, empty);
  return section;
}
