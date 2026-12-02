/**
 * Hardware check against a connected amp (read-only).
 *   npm run hw              identity + range-check every readable parameter
 *   npm run hw -- <prefix>  also print values under <prefix>
 */

import { Nextone } from '../src/lib/device';
import { findLeaves, inRange } from '../src/lib/params';
import { hex } from '../src/lib/protocol';
import { openNodeMidi } from './node-midi';

const prefix = process.argv[2];
const amp = await Nextone.connect(openNodeMidi());
try {
  const id = amp.identity!;
  console.log(`identity: device ${hex([id.deviceId])}, family ${hex(id.family)}, revision ${hex(id.revision)}`);

  let total = 0;
  let bad = 0;
  const t0 = performance.now();
  for (const leaf of findLeaves('', true)) {
    const raws = await amp.readRawLeaf(leaf);
    for (const p of leaf.params) {
      total++;
      if (!inRange(p, raws[p.key])) {
        bad++;
        console.log(`OUT OF RANGE ${leaf.path}.${p.key}: raw=${JSON.stringify(raws[p.key])} range=${p.min}..${p.max}`);
      }
    }
  }
  console.log(`${total} parameters read in ${((performance.now() - t0) / 1000).toFixed(1)}s, ${bad} out of range`);

  if (prefix) {
    for (const [path, v] of Object.entries(await amp.dump(prefix))) console.log(`${path} = ${JSON.stringify(v)}`);
  }
  process.exitCode = bad ? 1 : 0;
} finally {
  await amp.close();
}
