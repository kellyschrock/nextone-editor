/**
 * Read every readable parameter from the amp (system, the four TONE SETTING
 * slots and the current patch) and save it to a JSON file. Read-only.
 *
 *   npx tsx scripts/backup.ts [file]      default: backups/nextone-<timestamp>.json
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createBackup, describeBackup } from '../src/lib/backup';
import { Nextone } from '../src/lib/device';
import { openNodeMidi } from './node-midi';

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = process.argv[2] ?? path.join('backups', `nextone-${stamp}.json`);

const amp = await Nextone.connect(openNodeMidi());
try {
  const backup = await createBackup(amp);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(backup, null, 1) + '\n');
  const d = describeBackup(backup);
  console.log(`saved ${Object.keys(backup.values).length} values to ${file}`);
  console.log(`current sound: ${JSON.stringify(d.currentName)}`);
  d.slotNames.forEach((n, i) => console.log(`${i === 0 ? 'PANEL' : `slot ${i}`}: ${JSON.stringify(n)}`));
} finally {
  await amp.close();
}
