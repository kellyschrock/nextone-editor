/** Node transport over @julusian/midi (RtMidi), for scripts and hardware tests. */

import midi from '@julusian/midi';
import type { MidiTransport } from '../src/lib/device';

function findPort(port: midi.Input | midi.Output, match: string): number {
  const names: string[] = [];
  for (let i = 0; i < port.getPortCount(); i++) {
    const name = port.getPortName(i);
    names.push(name);
    if (name.toUpperCase().includes(match.toUpperCase())) return i;
  }
  throw new Error(`No MIDI port containing "${match}" (found: ${names.join(', ') || 'none'})`);
}

export function openNodeMidi(match = 'NEXTONE'): MidiTransport {
  const input = new midi.Input();
  const output = new midi.Output();
  input.ignoreTypes(false, true, true); // receive SysEx; ignore timing and active sensing
  input.openPort(findPort(input, match));
  output.openPort(findPort(output, match));

  const listeners = new Set<(data: number[]) => void>();
  input.on('message', (_dt: number, msg: number[]) => {
    if (msg[0] !== 0xf0 || msg[msg.length - 1] !== 0xf7) return;
    const data = msg.slice(1, -1);
    for (const cb of listeners) cb(data);
  });

  return {
    sendSysex(data) {
      output.sendMessage([0xf0, ...data, 0xf7]);
    },
    onSysex(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    close() {
      input.closePort();
      output.closePort();
    },
  };
}
