/**
 * Log front-panel changes the amp reports, decoded to parameters.
 *   npx tsx scripts/listen.ts [seconds]
 */

import { Nextone } from '../src/lib/device';
import { openNodeMidi } from './node-midi';

const seconds = Number(process.argv[2] ?? 30);
const amp = await Nextone.connect(openNodeMidi());
console.log(`editor mode on (level ${amp.communication?.level}, revision ${amp.communication?.revision}); listening for ${seconds}s…`);

let count = 0;
amp.onParamChange((path, value) => {
  count++;
  console.log(`${new Date().toISOString().slice(11, 23)} ${path} = ${JSON.stringify(value)}`);
});

await new Promise((r) => setTimeout(r, seconds * 1000));
await amp.close();
console.log(`editor mode off; ${count} change(s)`);
