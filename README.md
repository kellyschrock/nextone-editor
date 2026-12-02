# Nextone Editor

An open-source editor for the BOSS Nextone Special amplifier. It talks to the amp over USB MIDI
using Roland SysEx, and runs in a browser (Web MIDI) or as an Electron desktop app. It works on
Linux, Windows and macOS.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm run dev` | Web app with hot reload; open it in Chrome and allow MIDI access |
| `npm run electron:dev` | Electron app with hot reload |
| `npm run electron` | Build, then run the Electron app from `dist/` |
| `npm test` | Offline tests: protocol, parameter table, and device logic against a simulated amp |
| `npm run hw [-- <prefix>]` | Read-only check against a connected amp; optionally print values under a prefix |
| `npx tsx scripts/listen.ts [seconds]` | Log front-panel changes, decoded to parameter names |
| `npx tsx scripts/write-test.ts` | Write one value of each encoding to the amp, read it back, then restore the original |

Set `NEXTONE_SELFTEST=1` when starting Electron to run headless: it clicks Connect, prints the
result and exits.

Only one program can use the amp's MIDI port at a time on Windows, so close the BOSS editor
and any running scripts before connecting.

## Layout

- `src/lib/protocol.ts`: SysEx framing, addresses, checksums, value encoding
- `src/lib/params.ts`: the parameter table, with paths such as `temporary.lead_v2.effect.delay_time`
- `src/lib/device.ts`: the `Nextone` class (connect, read/write, get/set, dump, change events) over any `MidiTransport`
- `src/lib/webmidi.ts`: browser and Electron transport; `scripts/node-midi.ts`: Node transport
- `electron/main.ts`: Electron shell that grants MIDI permission to the app's own page only
- `nextone/`: Python version of the library with a CLI (`python -m nextone`), kept as a terminal test tool

## Protocol notes

- Roland RQ1 (`0x11`) / DT1 (`0x12`), manufacturer `0x41`, model ID `00 00 00 57`, 4-byte address and size.
- The device ID comes from the universal identity reply (`00` on the test unit).
- Blocks: system at `00000000`, custom slots 1-4 at `10000000`-`10030000`, temporary patch at `60000000`.
- `system.setup` (`00010000`, TONE SETTING) never answers reads, so it's treated as write-only.
- Editor handshake (`Nextone.connect` does it): read the communication level at `7F000000` (must be 2), write
  `1` to `7F000001` (editor mode), then read the revision at `7F000003`. The revision only answers once
  editor mode is on. `close()` writes `0` back.
- In editor mode the amp sends a DT1 for every front-panel change, one per value step, about 22 ms apart.
  Use `onParamChange` to receive them. Some knobs move several parameters: delay sets `ch_special.lead_delay`
  and `lead_v2.effect.delay_level`, reverb sets `lead_reverb` and `reverb_level`, boost sets `lead_boost` and
  `lead_ch.booster_gain`, and custom bottom/top also set the selected tube's power-amp low/high cut.
- The amp doesn't echo our writes, but it does report linked parameters it updates as a result. For example,
  writing `power_amp_6v6.bias` also updates `lead_tube_6v6.bias` to the same raw value.

This is an independent implementation. It contains no code or assets from BOSS/Roland software.
