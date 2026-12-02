/**
 * Compare: list how the current sound differs from a saved version (by
 * default the slot or library patch it came from), with a Revert button per
 * setting.
 */

import { describeSetting } from '../lib/describe';
import { formatValue } from '../lib/display';
import { LIBRARY_KEYS } from '../lib/library';
import type { Value } from '../lib/params';
import { modal } from './dialog';
import type { PatchLibrary } from './library';
import { SLOT_LABELS, SLOTS, slotNamePath, type AmpStore } from './store';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

interface Target {
  id: string;
  label: string;
  load: () => Promise<Record<string, Value>>;
}

/** Settings (relative keys) where `current` differs from `saved`, in editor order. */
export function patchDifferences(current: Record<string, Value>, saved: Record<string, Value>): string[] {
  return LIBRARY_KEYS.filter((k) => k in saved && k in current && current[k] !== saved[k]);
}

const show = (relKey: string, v: Value) => formatValue(`temporary.${relKey}`, v);

export function openCompareDialog(store: AmpStore, lib: PatchLibrary): Promise<void> {
  return modal<void>(
    (close) => {
      const connected = store.status.state === 'connected';
      const targets: Target[] = [];
      const base = store.baseline;
      if (base) targets.push({ id: 'baseline', label: `Saved version: ${base.label}`, load: async () => base.values });
      if (connected) {
        for (const slot of SLOTS) {
          targets.push({
            id: `slot${slot}`,
            label: `TONE SETTING ${SLOT_LABELS[slot]} “${String(store.get(slotNamePath(slot))).trimEnd()}”`,
            load: () => store.readSlot(slot),
          });
        }
      }
      for (const p of lib.list()) targets.push({ id: `lib:${p.id}`, label: `Library: “${p.name}”`, load: async () => p.values });

      const pick = el('select', 'compare-target');
      pick.setAttribute('aria-label', 'Compare with');
      for (const t of targets) {
        const o = el('option', undefined, t.label);
        o.value = t.id;
        pick.append(o);
      }
      const summary = el('p', 'modal-text');
      const table = el('div', 'compare-table');
      const actions = el('div', 'modal-actions');
      const revertAll = el('button', 'btn', 'Revert all');
      const done = el('button', 'btn primary', 'Close');
      revertAll.type = done.type = 'button';
      revertAll.title = 'Put every listed setting back to the saved value';
      done.addEventListener('click', () => close(undefined));
      actions.append(revertAll, done);

      let saved: Record<string, Value> = {};
      let savedLabel = '';

      let targetId = '';
      const render = () => {
        const current = store.temporarySnapshot();
        const diffs = patchDifferences(current, saved);
        // Everything put back to the saved version: nothing is unsaved any more.
        if (!diffs.length && targetId === 'baseline' && store.dirty) store.markSaved();
        table.replaceChildren();
        revertAll.disabled = diffs.length === 0;
        summary.textContent = diffs.length
          ? `${diffs.length} setting${diffs.length === 1 ? ' differs' : 's differ'} from ${savedLabel}.`
          : `The current sound is identical to ${savedLabel}.`;
        let section = '';
        for (const k of diffs) {
          const d = describeSetting(k);
          if (d.section !== section) {
            section = d.section;
            table.append(el('div', 'compare-section', section));
          }
          const row = el('div', 'compare-row');
          const revert = el('button', 'btn small', 'Revert');
          revert.type = 'button';
          revert.title = `Set ${d.label} back to ${show(k, saved[k])}`;
          revert.addEventListener('click', () => {
            store.set(`temporary.${k}`, saved[k]);
            render();
          });
          row.append(el('span', 'compare-label', d.label), el('span', 'compare-saved', show(k, saved[k])), el('span', 'compare-arrow', '→'), el('span', 'compare-current', show(k, current[k])), revert);
          table.append(row);
        }
      };

      const choose = async (id: string) => {
        const t = targets.find((x) => x.id === id);
        if (!t) return;
        summary.textContent = 'Reading…';
        table.replaceChildren();
        try {
          saved = await t.load();
          targetId = t.id;
          savedLabel = t.label.replace(/^Saved version: /, '');
          render();
        } catch (e) {
          summary.textContent = (e as Error).message;
        }
      };
      pick.addEventListener('change', () => void choose(pick.value));
      revertAll.addEventListener('click', () => {
        const current = store.temporarySnapshot();
        for (const k of patchDifferences(current, saved)) store.set(`temporary.${k}`, saved[k]);
        render();
      });

      if (base) {
        void choose('baseline');
      } else if (connected) {
        // No remembered saved version (e.g. loaded before the editor connected):
        // start with the stored slot closest to the current sound.
        void (async () => {
          summary.textContent = 'Finding the closest TONE SETTING…';
          const current = store.temporarySnapshot();
          let best = { id: 'slot0', n: Infinity };
          for (const slot of SLOTS) {
            const n = patchDifferences(current, await store.readSlot(slot)).length;
            if (n < best.n) best = { id: `slot${slot}`, n };
          }
          pick.value = best.id;
          await choose(best.id);
          summary.textContent += ' (The closest stored TONE SETTING; pick another above.)';
        })();
      } else if (targets.length) {
        void choose(targets[0].id);
      } else {
        summary.textContent = 'Nothing to compare with yet: load a TONE SETTING or a library patch first, or connect to the amp.';
      }
      const head = el('div', 'compare-head');
      head.append(el('span', 'control-label', 'Compare with'), pick);
      return [head, summary, table, actions];
    },
    { title: 'Compare' },
  ).then(() => undefined);
}
