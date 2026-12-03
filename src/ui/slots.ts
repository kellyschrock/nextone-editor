/**
 * TONE SETTING sidebar (the amp's four stored patches) and the WRITE dialog
 * that names the current patch and saves it into a slot.
 */

import { confirmDialog, modal } from './dialog';
import { SLOT_LABELS, SLOTS, slotNamePath, type AmpStore } from './store';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const nameOf = (store: AmpStore, slot: number) => String(store.get(slotNamePath(slot))).trimEnd();
const isConnected = (store: AmpStore) => store.status.state === 'connected';

/** WRITE: name the patch being edited and save it into a TONE SETTING slot. */
export function openWriteDialog(store: AmpStore): Promise<void> {
  return modal<void>(
    (close) => {
      const nameLabel = el('label', 'modal-field');
      const name = el('input', 'name-input');
      name.maxLength = 16;
      name.spellcheck = false;
      name.value = String(store.get('temporary.common.name')).trimEnd();
      nameLabel.append(el('span', undefined, 'Patch name'), name);

      // Default to the slot the current sound came from (chosen here or on the amp), if known; never guess one.
      let target: number | null = store.activeSlot;
      const list = el('div', 'slot-choices');
      list.setAttribute('role', 'radiogroup');
      list.setAttribute('aria-label', 'Write to');
      const radios = SLOTS.map((slot) => {
        const b = el('button', 'slot-choice');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.append(el('span', 'slot-label', SLOT_LABELS[slot]), el('span', 'slot-name', nameOf(store, slot)));
        b.addEventListener('click', () => {
          target = slot;
          refresh();
        });
        list.append(b);
        return b;
      });

      const warning = el('p', 'modal-text');
      const error = el('p', 'modal-error');
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const write = el('button', 'btn primary', 'Write');
      cancel.type = write.type = 'button';
      actions.append(cancel, write);

      const clean = () => name.value.replace(/[^\x20-\x7d]/g, '').slice(0, 16);
      const refresh = () => {
        radios.forEach((b, i) => {
          b.classList.toggle('active', i === target);
          b.setAttribute('aria-checked', String(i === target));
        });
        warning.textContent =
          target === null
            ? 'Pick the TONE SETTING to save into.'
            : `This replaces “${nameOf(store, target)}” in TONE SETTING ${SLOT_LABELS[target]} with the current sound, named “${clean() || '(blank)'}”.`;
        write.disabled = !isConnected(store) || target === null;
      };
      name.addEventListener('input', refresh);
      cancel.addEventListener('click', () => close(null));
      write.addEventListener('click', async () => {
        write.disabled = cancel.disabled = true;
        error.textContent = '';
        write.textContent = 'Writing…';
        try {
          if (target === null) return;
          await store.writeToSlot(target, clean());
          close(undefined);
        } catch (e) {
          error.textContent = (e as Error).message;
          write.textContent = 'Write';
          write.disabled = cancel.disabled = false;
        }
      });
      refresh();
      queueMicrotask(() => name.select());
      return [nameLabel, el('div', 'modal-subtitle', 'Write to TONE SETTING'), list, warning, error, actions];
    },
    { title: 'Write patch' },
  ).then(() => undefined);
}

/** Sidebar listing the four TONE SETTING slots; click to load one. */
export function slotSidebar(store: AmpStore): HTMLElement {
  const side = el('aside', 'sidebar');
  side.append(el('h2', 'sidebar-title', 'TONE SETTING'));
  const list = el('div', 'slot-list');
  const hint = el('p', 'sidebar-hint');
  const rows = SLOTS.map((slot) => {
    const b = el('button', 'slot-row');
    b.type = 'button';
    const name = el('span', 'slot-name');
    b.append(el('span', 'slot-label', SLOT_LABELS[slot]), name);
    store.watch(slotNamePath(slot), (v) => (name.textContent = String(v).trimEnd() || '(no name)'));
    b.addEventListener('click', async () => {
      if (!isConnected(store)) return;
      const reload = store.activeSlot === slot;
      if (reload && !store.dirty) return; // already loaded and unchanged
      // Only ask when there are unsaved changes that loading would throw away.
      if (store.dirty) {
        const ok = await confirmDialog(
          reload ? `Reload TONE SETTING ${SLOT_LABELS[slot]}?` : `Load TONE SETTING ${SLOT_LABELS[slot]}?`,
          reload
            ? `This throws away your changes and goes back to “${nameOf(store, slot)}” as it’s saved.`
            : `The amp switches to “${nameOf(store, slot)}”. Your unsaved changes to the current sound are lost; use WRITE or Save current first to keep them.`,
          reload ? 'Discard changes' : 'Load',
        );
        if (!ok) return;
      }
      b.classList.add('busy');
      try {
        await store.selectSlot(slot);
      } catch (e) {
        hint.textContent = (e as Error).message;
      } finally {
        b.classList.remove('busy');
      }
    });
    list.append(b);
    return b;
  });
  store.onActiveSlot((active) => rows.forEach((b, i) => b.classList.toggle('active', i === active)));
  store.onStatus((s) => {
    const on = s.state === 'connected';
    side.classList.toggle('offline', !on);
    rows.forEach((b) => (b.disabled = !on));
    hint.textContent = on ? 'Click a slot to load it. You’re only asked first if you have unsaved changes.' : 'Connect to see the amp’s stored tone settings.';
  });
  side.append(list, hint);
  return side;
}
