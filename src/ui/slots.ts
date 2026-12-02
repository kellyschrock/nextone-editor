/**
 * TONE SETTING sidebar (the amp's four stored patches) and the WRITE dialog
 * that names the current patch and saves it into a slot.
 */

import { SLOT_LABELS, SLOTS, slotNamePath, type AmpStore } from './store';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const nameOf = (store: AmpStore, slot: number) => String(store.get(slotNamePath(slot))).trimEnd();
const isConnected = (store: AmpStore) => store.status.state === 'connected';

/** Modal dialog helper. Resolves with the value passed to close(), or null if dismissed. */
function modal<T>(build: (close: (value: T | null) => void) => HTMLElement[], opts: { title: string }): Promise<T | null> {
  return new Promise((resolve) => {
    const dlg = el('dialog', 'modal');
    dlg.setAttribute('aria-label', opts.title);
    const close = (value: T | null) => {
      dlg.close();
      dlg.remove();
      resolve(value);
    };
    dlg.append(el('h2', 'modal-title', opts.title), ...build(close));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Yes/no confirmation. */
export function confirmDialog(title: string, message: string, okLabel: string): Promise<boolean> {
  return modal<boolean>(
    (close) => {
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const ok = el('button', 'btn primary', okLabel);
      cancel.type = ok.type = 'button';
      cancel.addEventListener('click', () => close(false));
      ok.addEventListener('click', () => close(true));
      actions.append(cancel, ok);
      queueMicrotask(() => ok.focus());
      return [el('p', 'modal-text', message), actions];
    },
    { title },
  ).then((v) => v === true);
}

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

      // No default target unless a slot was loaded/written from here: never pick one for the user.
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
      if (!isConnected(store) || store.activeSlot === slot) return;
      const ok = await confirmDialog(
        `Load TONE SETTING ${SLOT_LABELS[slot]}?`,
        `The amp switches to “${nameOf(store, slot)}”. Unsaved changes to the current sound are lost; use WRITE first to keep them.`,
        'Load',
      );
      if (!ok) return;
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
    hint.textContent = on ? 'Click a slot to load it. WRITE saves the current sound into a slot.' : 'Connect to see the amp’s stored tone settings.';
  });
  side.append(list, hint);
  return side;
}
