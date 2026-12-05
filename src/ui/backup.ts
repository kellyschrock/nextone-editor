/**
 * Backup and Restore in the editor.
 *
 * - Backup reads everything from the amp and downloads it as a JSON file.
 * - Every connection also takes an automatic snapshot, kept in the browser's
 *   storage (the last five), so there's always a recent copy.
 * - Restore loads a file or a snapshot, compares it with the amp, and
 *   restores only the parts the user checks. Nothing is checked by default.
 */

import { type Backup, compareWithAmp, createBackup, describeBackup, parseBackup, type PartComparison, restoreBackup, type RestoreTargets } from '../lib/backup';
import { modal } from './dialog';
import type { AmpStore } from './store';

const SNAPSHOT_KEY = 'nextone-editor.snapshots';
const MAX_SNAPSHOTS = 5;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const fmtDate = (d: Date) => d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// ------------------------------------------------------------- snapshots

export function loadSnapshots(): Backup[] {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as unknown[]).flatMap((b) => {
      try {
        return [parseBackup(JSON.stringify(b))];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function saveSnapshot(backup: Backup) {
  const list = [backup, ...loadSnapshots()].slice(0, MAX_SNAPSHOTS);
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(list));
  } catch {
    /* storage full or unavailable: the file download still works */
  }
}

/** Take an automatic snapshot each time the editor connects. */
export function autoSnapshot(store: AmpStore, onDone: (msg: string) => void) {
  let wasConnected = false;
  store.onStatus(async (s) => {
    const connected = s.state === 'connected';
    if (connected && !wasConnected) {
      try {
        const backup = await store.withAmp((amp) => createBackup(amp));
        saveSnapshot(backup);
        onDone(`Snapshot saved ${fmtDate(new Date(backup.created))}`);
      } catch {
        /* not fatal: e.g. disconnected meanwhile */
      }
    }
    wasConnected = connected;
  });
}

// ------------------------------------------------------------- backup

function download(backup: Backup) {
  const stamp = backup.created.replace(/[:.]/g, '-').slice(0, 19);
  const blob = new Blob([JSON.stringify(backup, null, 1) + '\n'], { type: 'application/json' });
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nextone-${stamp}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function openBackupDialog(store: AmpStore): Promise<void> {
  return modal<void>(
    (close) => {
      const text = el('p', 'modal-text', 'Reading every setting from the amp…');
      const actions = el('div', 'modal-actions');
      const done = el('button', 'btn primary', 'Close');
      done.type = 'button';
      done.disabled = true;
      done.addEventListener('click', () => close(undefined));
      actions.append(done);
      store
        .withAmp((amp) => createBackup(amp, (m) => (text.textContent = m)))
        .then((backup) => {
          saveSnapshot(backup);
          download(backup);
          const d = describeBackup(backup);
          text.textContent = `Saved ${Object.keys(backup.values).length} settings: system, PANEL “${d.slotNames[0]}”, 1 “${d.slotNames[1]}”, 2 “${d.slotNames[2]}”, 3 “${d.slotNames[3]}” and the current sound. The file is in your downloads; a copy is also kept in the editor’s recent snapshots.`;
        })
        .catch((e) => {
          text.textContent = `Backup failed: ${(e as Error).message}`;
          text.className = 'modal-error';
        })
        .finally(() => {
          done.disabled = false;
          done.focus();
        });
      return [text, actions];
    },
    { title: 'Backup' },
  ).then(() => undefined);
}

// ------------------------------------------------------------- restore

export function openRestoreDialog(store: AmpStore): Promise<void> {
  return modal<void>(
    (close) => {
      let backup: Backup | null = null;
      let parts: PartComparison[] = [];
      const chosen = new Set<string>();

      // Source: file or snapshot
      const source = el('div', 'restore-source');
      const fileInput = el('input');
      fileInput.type = 'file';
      fileInput.accept = '.json,application/json';
      fileInput.hidden = true;
      const fileBtn = el('button', 'btn', 'Open backup file…');
      fileBtn.type = 'button';
      fileBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        try {
          choose(parseBackup(await f.text()), f.name);
        } catch (e) {
          status.textContent = (e as Error).message;
          status.className = 'modal-error';
        }
      });
      source.append(fileBtn, fileInput);
      const snaps = loadSnapshots();
      if (snaps.length) {
        const list = el('div', 'snapshot-list');
        list.append(el('div', 'modal-subtitle', 'Or a recent snapshot'));
        for (const s of snaps) {
          const d = describeBackup(s);
          const b = el('button', 'snapshot');
          b.type = 'button';
          b.append(el('span', 'snapshot-date', fmtDate(d.created)), el('span', 'snapshot-names', d.slotNames.join(' · ')));
          b.addEventListener('click', () => choose(s, `snapshot ${fmtDate(d.created)}`));
          list.append(b);
        }
        source.append(list);
      }

      const status = el('p', 'modal-text');
      const table = el('div', 'restore-parts');
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const go = el('button', 'btn primary', 'Restore');
      cancel.type = go.type = 'button';
      go.disabled = true;
      actions.append(cancel, go);
      cancel.addEventListener('click', () => close(null));

      const refresh = () => {
        go.disabled = chosen.size === 0;
        const what = parts.filter((p) => chosen.has(p.id));
        status.className = 'modal-text';
        status.textContent = what.length
          ? 'This replaces on the amp: ' +
            what.map((p) => (p.backupName !== undefined ? `${p.label} (“${p.ampName}” → “${p.backupName}”)` : p.label)).join(', ') +
            '.'
          : backup
            ? 'Check what to restore. Parts that already match the amp are grayed out.'
            : '';
      };

      const choose = async (b: Backup, label: string) => {
        backup = b;
        chosen.clear();
        table.replaceChildren();
        status.className = 'modal-text';
        status.textContent = `Comparing ${label} with the amp…`;
        go.disabled = true;
        try {
          parts = await store.withAmp((amp) => compareWithAmp(amp, b));
        } catch (e) {
          status.textContent = (e as Error).message;
          status.className = 'modal-error';
          return;
        }
        table.append(el('div', 'modal-subtitle', `From ${label} (${fmtDate(new Date(b.created))})`));
        for (const p of parts) {
          const row = el('label', 'restore-part');
          const box = el('input');
          box.type = 'checkbox';
          box.disabled = p.differing <= 0;
          box.addEventListener('change', () => {
            if (box.checked) chosen.add(p.id);
            else chosen.delete(p.id);
            refresh();
          });
          const name = p.backupName !== undefined ? `“${p.backupName}”` : '';
          const state = p.differing < 0 ? 'not in backup' : p.differing === 0 ? 'same as amp' : `${p.differing} differ`;
          row.append(box, el('span', 'part-label', p.label), el('span', 'part-name', name), el('span', `part-state${p.differing > 0 ? ' differs' : ''}`, state));
          table.append(row);
        }
        refresh();
      };

      go.addEventListener('click', async () => {
        if (!backup) return;
        const targets: RestoreTargets = {
          slots: parts.filter((p) => chosen.has(p.id) && p.slot !== undefined).map((p) => p.slot!),
          system: chosen.has('system'),
          current: chosen.has('current'),
        };
        go.disabled = cancel.disabled = fileBtn.disabled = true;
        table.inert = true;
        try {
          const summary = await store.withAmp((amp) => restoreBackup(amp, backup!, targets, (m) => (status.textContent = `${m}…`)));
          status.textContent = summary.join('. ') + '.';
          go.hidden = true;
          cancel.textContent = 'Close';
        } catch (e) {
          status.textContent = `Restore stopped: ${(e as Error).message} Nothing after that point was changed; the current sound was put back.`;
          status.className = 'modal-error';
          cancel.textContent = 'Close';
        } finally {
          cancel.disabled = false;
        }
      });

      if (snaps.length) void choose(snaps[0], `snapshot ${fmtDate(describeBackup(snaps[0]).created)}`);
      return [el('p', 'modal-text', 'Pick a backup, then check exactly what to put back.'), source, table, status, actions];
    },
    { title: 'Restore' },
  ).then(() => undefined);
}
