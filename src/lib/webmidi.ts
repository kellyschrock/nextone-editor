/** Web MIDI transport (Chrome, Edge, Firefox; needs SysEx permission). */

import type { MidiTransport } from './device';

export const PORT_MATCH = 'NEXTONE';

function findPort<T extends MIDIPort>(ports: Iterable<T>, match: string): T | undefined {
  const m = match.toUpperCase();
  for (const p of ports) if ((p.name ?? '').toUpperCase().includes(m)) return p;
  return undefined;
}

export async function openWebMidi(match = PORT_MATCH): Promise<MidiTransport> {
  if (!navigator.requestMIDIAccess) throw new Error('This browser does not support Web MIDI.');
  const access = await navigator.requestMIDIAccess({ sysex: true });
  const input = findPort(access.inputs.values(), match);
  const output = findPort(access.outputs.values(), match);
  if (!input || !output) {
    const names = [...access.inputs.values(), ...access.outputs.values()].map((p) => p.name);
    throw new Error(`No MIDI port containing "${match}" (found: ${names.join(', ') || 'none'})`);
  }
  await Promise.all([input.open(), output.open()]);

  const listeners = new Set<(data: number[]) => void>();
  const onMessage = (e: MIDIMessageEvent) => {
    const d = e.data;
    if (!d || d[0] !== 0xf0 || d[d.length - 1] !== 0xf7) return;
    const data = Array.from(d.subarray(1, -1));
    for (const cb of listeners) cb(data);
  };
  input.addEventListener('midimessage', onMessage);

  return {
    sendSysex(data) {
      output.send([0xf0, ...data, 0xf7]);
    },
    onSysex(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    close() {
      input.removeEventListener('midimessage', onMessage);
      void input.close();
      void output.close();
    },
  };
}
