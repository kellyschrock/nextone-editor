/**
 * Read every readable parameter from the amp (system, the four TONE SETTING
 * slots and the current patch) and save it to a JSON file. Read-only.
 *
 *   npx tsx scripts/backup.ts [file]      default: backups/nextone-<timestamp>.json
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Nextone } from '../src/lib/device';
import { findLeaves, type Value } from '../src/lib/params';
import { hex } from '../src/lib/protocol';
import { openNodeMidi } from './node-midi';

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = process.argv[2] ?? path.join('backups', `nextone-${stamp}.json`);

const amp = await Nextone.connect(openNodeMidi());
try {
  const values: Record<string, Value> = {};
  for (const leaf of findLeaves('', true)) {
    for (const [k, v] of Object.entries(await amp.readLeaf(leaf))) values[`${leaf.path}.${k}`] = v;
  }
  const backup = {
    format: 'nextone-editor-backup',
    version: 1,
    created: new Date().toISOString(),
    identity: amp.identity && { deviceId: amp.identity.deviceId, family: hex(amp.identity.family), revision: hex(amp.identity.revision) },
    values,
  };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(backup, null, 1) + '\n');
  const names = [1, 2, 3, 4].map((i) => `custom${i}: ${JSON.stringify(String(values[`custom${i}.common.name`]).trimEnd())}`);
  console.log(`saved ${Object.keys(values).length} values to ${file}`);
  console.log(`current patch: ${JSON.stringify(String(values['temporary.common.name']).trimEnd())}`);
  console.log(names.join('\n'));
} finally {
  await amp.close();
}
