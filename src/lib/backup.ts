/**
 * Backups of the amp's settings and restoring them.
 *
 * A backup holds every readable parameter: system settings, the four TONE
 * SETTING slots (custom1-4) and the current patch (temporary). Restoring a
 * slot goes through the current patch, the only way the amp accepts a whole
 * patch:
 *
 *   1. remember the current patch
 *   2. write the backup's slot values into the current patch, verify them
 *   3. WRITE the current patch into the slot, verify the slot
 *   4. put the remembered current patch back, verify it
 *
 * Every step verifies before moving on and stops on the first mismatch.
 */

import type { Nextone } from './device';
import { formatValue } from './display';
import { findLeaves, PARAMS, toRaw, type Value } from './params';
import { hex } from './protocol';

export const BACKUP_FORMAT = 'nextone-editor-backup';
export const PATCH_PARAMS = 411;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: 1;
  created: string;
  identity?: { deviceId: number; family: string; revision: string } | null;
  values: Record<string, Value>;
}

/** What to restore. Slots are 0 = PANEL, 1-3. */
export interface RestoreTargets {
  slots?: number[];
  system?: boolean;
  /** Restore the backup's current (unsaved) patch. Otherwise the amp's current patch is kept. */
  current?: boolean;
}

export type Progress = (message: string) => void;

export class RestoreError extends Error {
  override name = 'RestoreError';
}

const slotBlock = (slot: number) => `custom${slot + 1}`;

/** Read every readable parameter from the amp. */
export async function createBackup(amp: Nextone, progress: Progress = () => {}): Promise<Backup> {
  const values: Record<string, Value> = {};
  const leaves = findLeaves('', true);
  for (const [i, leaf] of leaves.entries()) {
    if (i % 10 === 0) progress(`Reading ${Math.round((100 * i) / leaves.length)}%`);
    for (const [k, v] of Object.entries(await amp.readLeaf(leaf))) values[`${leaf.path}.${k}`] = v;
  }
  const id = amp.identity;
  return {
    format: BACKUP_FORMAT,
    version: 1,
    created: new Date().toISOString(),
    identity: id && { deviceId: id.deviceId, family: hex(id.family), revision: hex(id.revision) },
    values,
  };
}

/** Parse and validate a backup file. Throws RestoreError with a readable reason. */
export function parseBackup(text: string): Backup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new RestoreError('This file is not valid JSON.');
  }
  const b = data as Partial<Backup>;
  if (!b || b.format !== BACKUP_FORMAT) throw new RestoreError('This is not a Nextone Editor backup file.');
  if (b.version !== 1) throw new RestoreError(`Unsupported backup version ${String(b.version)}.`);
  if (!b.values || typeof b.values !== 'object') throw new RestoreError('The backup has no settings in it.');
  for (const [path, v] of Object.entries(b.values)) {
    const ref = PARAMS.get(path);
    if (!ref) throw new RestoreError(`Unknown setting in backup: ${path}`);
    try {
      toRaw(ref.param, v); // range check on the display value
    } catch {
      throw new RestoreError(`Setting out of range in backup: ${path} = ${JSON.stringify(v)}`);
    }
  }
  return b as Backup;
}

/** The values of one block (e.g. "custom2"), keyed relative to the block ("common.name"). */
export function blockValues(values: Record<string, Value>, prefix: string): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(values)) if (k.startsWith(prefix + '.')) out[k.slice(prefix.length + 1)] = v;
  return out;
}

/** Keys where two value maps differ. */
export function differences(a: Record<string, Value>, b: Record<string, Value>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
}

/** Does the backup hold a complete copy of this patch block? */
export function hasCompletePatch(backup: Backup, prefix: string): boolean {
  return Object.keys(blockValues(backup.values, prefix)).length === PATCH_PARAMS;
}

export async function readBlock(amp: Nextone, prefix: string): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const leaf of findLeaves(prefix, true)) {
    for (const [k, v] of Object.entries(await amp.readLeaf(leaf))) out[`${leaf.path.slice(prefix.length + 1)}.${k}`] = v;
  }
  return out;
}

/**
 * Make the amp's block match `target`, writing only what differs, then
 * verify. Leaf blocks with several changes are sent as one message (much
 * faster); some writes make the amp update linked parameters, so this
 * repeats (later passes setting by setting) until everything matches.
 * Returns how many settings it had to change.
 */
export async function applyValues(amp: Nextone, prefix: string, target: Record<string, Value>, what: string, progress: Progress = () => {}): Promise<number> {
  const keys = Object.keys(target);
  let changed = 0;
  for (let pass = 0; pass < 3; pass++) {
    const now = await readBlock(amp, prefix);
    const toWrite = keys.filter((k) => now[k] !== target[k]);
    if (!toWrite.length) return changed;
    if (pass === 0) changed = toWrite.length;
    const done = new Set<string>();
    if (pass === 0) {
      for (const leaf of findLeaves(prefix, true)) {
        const rel = leaf.path.slice(prefix.length + 1);
        const leafKeys = leaf.params.map((p) => `${rel}.${p.key}`);
        const diffs = leafKeys.filter((k) => toWrite.includes(k));
        if (diffs.length < 3 || !leafKeys.every((k) => k in target)) continue;
        progress(`${what}: ${rel}`);
        await amp.writeLeaf(leaf, Object.fromEntries(leaf.params.map((p) => [p.key, target[`${rel}.${p.key}`]])));
        diffs.forEach((k) => done.add(k));
      }
    }
    for (const k of toWrite) if (!done.has(k)) await amp.set(`${prefix}.${k}`, target[k]);
  }
  const after = pick(await readBlock(amp, prefix), keys);
  const check = differences(after, target);
  if (check.length) {
    const shown = (k: string, v: Value) => (typeof v === 'number' ? formatValue(`${prefix}.${k}`, v) : JSON.stringify(v));
    const detail = check.slice(0, 5).map((k) => `${k}: wanted ${shown(k, target[k])}, the amp has ${shown(k, after[k])}`);
    throw new RestoreError(`${what}: ${check.length} setting${check.length === 1 ? '' : 's'} did not take (${detail.join('; ')}).`);
  }
  return changed;
}

const pick = (o: Record<string, Value>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));

/**
 * Restore the chosen parts of a backup. Resolves with a summary line per
 * part; throws RestoreError on the first verification failure (after trying
 * to put the current patch back).
 */
export async function restoreBackup(amp: Nextone, backup: Backup, targets: RestoreTargets, progress: Progress = () => {}): Promise<string[]> {
  const summary: string[] = [];
  const slots = [...new Set(targets.slots ?? [])].sort();
  for (const slot of slots) {
    if (!(slot >= 0 && slot <= 3)) throw new RestoreError(`Slot ${slot} doesn't exist.`);
    if (!hasCompletePatch(backup, slotBlock(slot))) throw new RestoreError(`The backup doesn't have a complete copy of slot ${slot}.`);
  }
  if (targets.current && !hasCompletePatch(backup, 'temporary')) throw new RestoreError("The backup doesn't have the current sound.");

  if (targets.system) {
    progress('Restoring system settings');
    const n = await applyValues(amp, 'system', blockValues(backup.values, 'system'), 'System settings');
    summary.push(`System settings: ${n ? `${n} changed` : 'already matched'}`);
  }

  if (slots.length || targets.current) {
    progress('Remembering the current sound');
    const current = await readBlock(amp, 'temporary');
    let failure: unknown = null;
    try {
      for (const slot of slots) {
        const label = slot === 0 ? 'PANEL' : `slot ${slot}`;
        const want = blockValues(backup.values, slotBlock(slot));
        if (!differences(await readBlock(amp, slotBlock(slot)), want).length) {
          summary.push(`TONE SETTING ${label}: already matched the backup`);
          continue;
        }
        progress(`Restoring ${label}: loading the backup's settings`);
        await applyValues(amp, 'temporary', want, `Restoring ${label}`);
        progress(`Restoring ${label}: writing`);
        await amp.writePatch(slot);
        const after = differences(await readBlock(amp, slotBlock(slot)), want);
        if (after.length) throw new RestoreError(`${label} doesn't match the backup after writing (${after.slice(0, 5).join(', ')}).`);
        summary.push(`TONE SETTING ${label}: restored “${String(want['common.name']).trimEnd()}”`);
      }
    } catch (e) {
      failure = e;
    }
    // Put back either the backup's current sound or the one the amp had.
    const finalCurrent = targets.current ? blockValues(backup.values, 'temporary') : current;
    progress(targets.current ? 'Restoring the current sound' : 'Putting the current sound back');
    const n = await applyValues(amp, 'temporary', finalCurrent, 'Current sound');
    if (targets.current) summary.push(`Current sound: ${n ? 'restored' : 'already matched'}`);
    if (failure) throw failure;
  }
  return summary;
}

/** Short description of a backup for lists: date and slot names. */
export function describeBackup(backup: Backup): { created: Date; slotNames: string[]; currentName: string } {
  const name = (p: string) => String(backup.values[p] ?? '').trimEnd();
  return {
    created: new Date(backup.created),
    slotNames: [0, 1, 2, 3].map((s) => name(`${slotBlock(s)}.common.name`)),
    currentName: name('temporary.common.name'),
  };
}

export const RESTORE_PARTS = [
  { id: 'system', prefix: 'system', label: 'System settings' },
  { id: 'slot0', prefix: 'custom1', label: 'TONE SETTING PANEL', slot: 0 },
  { id: 'slot1', prefix: 'custom2', label: 'TONE SETTING 1', slot: 1 },
  { id: 'slot2', prefix: 'custom3', label: 'TONE SETTING 2', slot: 2 },
  { id: 'slot3', prefix: 'custom4', label: 'TONE SETTING 3', slot: 3 },
  { id: 'current', prefix: 'temporary', label: 'Current sound' },
] as const;

export interface PartComparison {
  id: (typeof RESTORE_PARTS)[number]['id'];
  label: string;
  slot?: number;
  /** Patch name in the backup and on the amp (patch parts only). */
  backupName?: string;
  ampName?: string;
  /** Settings that differ between the backup and the amp; -1 if the backup lacks this part. */
  differing: number;
}

/** Compare each restorable part of a backup with the amp. Read-only. */
export async function compareWithAmp(amp: Nextone, backup: Backup): Promise<PartComparison[]> {
  const out: PartComparison[] = [];
  for (const part of RESTORE_PARTS) {
    const want = blockValues(backup.values, part.prefix);
    const isPatch = part.prefix !== 'system';
    const complete = isPatch ? Object.keys(want).length === PATCH_PARAMS : Object.keys(want).length > 0;
    const now = await readBlock(amp, part.prefix);
    out.push({
      id: part.id,
      label: part.label,
      slot: 'slot' in part ? part.slot : undefined,
      backupName: isPatch ? String(want['common.name'] ?? '').trimEnd() : undefined,
      ampName: isPatch ? String(now['common.name'] ?? '').trimEnd() : undefined,
      differing: complete ? differences(pick(now, Object.keys(want)), want).length : -1,
    });
  }
  return out;
}
