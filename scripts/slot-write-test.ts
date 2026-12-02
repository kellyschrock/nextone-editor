/**
 * Zero-risk check of PATCH_WRITE on a real amp:
 *
 *   1. Check the slot on the amp still matches the backup file.
 *   2. Remember the current (temporary) sound.
 *   3. Load the slot (TONE SETTING) and check the temporary patch is an exact
 *      copy of the slot. Abort without writing if anything differs.
 *   4. WRITE the temporary patch back into the same slot (an identical copy).
 *   5. Check the slot still matches the backup, value for value.
 *   6. Put the remembered current sound back with ordinary parameter writes.
 *
 *   npx tsx scripts/slot-write-test.ts <backup.json> [slot=3]
 */

import { readFileSync } from 'node:fs';
import { Nextone } from '../src/lib/device';
import { findLeaves, type Value } from '../src/lib/params';
import { openNodeMidi } from './node-midi';

const backupFile = process.argv[2];
const slot = Number(process.argv[3] ?? 3);
if (!backupFile || !(slot >= 0 && slot <= 3)) {
  console.error('usage: slot-write-test.ts <backup.json> [slot 0-3]');
  process.exit(2);
}
const block = `custom${slot + 1}`;
const backup: Record<string, Value> = JSON.parse(readFileSync(backupFile, 'utf8')).values;

async function readBlock(amp: Nextone, prefix: string): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const leaf of findLeaves(prefix, true)) {
    for (const [k, v] of Object.entries(await amp.readLeaf(leaf))) out[`${leaf.path.slice(prefix.length + 1)}.${k}`] = v;
  }
  return out;
}

/** Keys (relative to the block) where `a` and `b` differ. */
const differences = (a: Record<string, Value>, b: Record<string, Value>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

const fromBackup = (prefix: string) =>
  Object.fromEntries(Object.entries(backup).filter(([k]) => k.startsWith(prefix + '.')).map(([k, v]) => [k.slice(prefix.length + 1), v]));

const amp = await Nextone.connect(openNodeMidi());
let failed = false;
const step = (n: number, text: string) => console.log(`${n}. ${text}`);
let savedTemporary: Record<string, Value> | null = null;
try {
  // 1
  const slotBefore = await readBlock(amp, block);
  const expected = fromBackup(block);
  const d1 = differences(slotBefore, expected);
  if (Object.keys(expected).length !== 411 || d1.length) {
    throw new Error(`slot ${slot} doesn't match the backup (${d1.length} differences: ${d1.slice(0, 5).join(', ')}); not writing`);
  }
  step(1, `slot ${slot} "${String(slotBefore['common.name']).trimEnd()}" matches the backup (411 values)`);

  // 2
  savedTemporary = await readBlock(amp, 'temporary');
  step(2, `remembered the current sound "${String(savedTemporary['common.name']).trimEnd()}"`);

  // 3
  await amp.set('system.setup.tone_setting', slot);
  await new Promise((r) => setTimeout(r, 500));
  const loaded = await readBlock(amp, 'temporary');
  const d3 = differences(loaded, slotBefore);
  if (d3.length) {
    throw new Error(`after loading, the current patch differs from slot ${slot} in ${d3.length} values (${d3.slice(0, 5).join(', ')}); not writing`);
  }
  step(3, `loaded slot ${slot}; the current patch is an exact copy of it`);

  // 4
  await amp.writePatch(slot);
  step(4, `WRITE to slot ${slot} acknowledged by the amp`);

  // 5
  const slotAfter = await readBlock(amp, block);
  const d5 = differences(slotAfter, expected);
  if (d5.length) throw new Error(`slot ${slot} changed after the write in ${d5.length} values: ${d5.slice(0, 8).join(', ')}`);
  step(5, `slot ${slot} still matches the backup, all 411 values`);
} catch (e) {
  failed = true;
  console.error(`STOPPED: ${(e as Error).message}`);
} finally {
  // 6: put the current sound back if we changed it
  if (savedTemporary) {
    const now = await readBlock(amp, 'temporary');
    const toFix = differences(now, savedTemporary);
    for (const k of toFix) await amp.set(`temporary.${k}`, savedTemporary[k]);
    const check = differences(await readBlock(amp, 'temporary'), savedTemporary);
    if (check.length) {
      failed = true;
      console.error(`6. RESTORE INCOMPLETE: ${check.length} values differ: ${check.slice(0, 8).join(', ')}`);
    } else {
      step(6, `current sound restored (${toFix.length} values put back, all 411 verified)`);
    }
  }
  await amp.close();
}
console.log(failed ? 'FAILED' : 'PASSED');
process.exitCode = failed ? 1 : 0;
