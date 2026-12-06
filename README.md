# Nextone Editor

An open-source editor for the BOSS Nextone Special amplifier. It talks to the amp over USB MIDI
using Roland SysEx, and runs in a browser (Web MIDI) or as an Electron desktop app. It works on
Linux, Windows and macOS.

## Knobs

Drag a knob up or down. Move slowly for fine control: one step every few pixels, whatever the range. Move faster
to cover more ground. Hold **Shift** for finer still. A click doesn't change anything, and a shaky hand won't
flicker the value back and forth. The mouse wheel moves one step per notch (Shift: always one step); scrolling the
page past a knob keeps scrolling the page. Arrow keys step by one, Page Up/Down by a tenth of the range.
Double-click a knob to type a number.

## Paragraphic EQ

Every parametric EQ (PRE AMP IN and PRE AMP OUT CH EQ of each channel, and the SYSTEM EQ) shows its frequency
response as a curve with a point per band. Drag **LM** and **HM** (the mids) sideways for frequency and up or down
for gain, and use the wheel over them for the width (Q). Drag **L** and **H** (the shelves) up or down, and **LC**
and **HC** (the cuts) sideways; a dashed cut is off (FLAT). Points snap to the amp's steps. Shift keeps a drag to
one direction, a double-click resets a point, and the arrow keys (Page Up/Down for Q) move a focused point. The
dials underneath still work. BOSS doesn't publish the shelf frequencies or the cut slopes, so the curve assumes
100 Hz and 8 kHz shelves and 12 dB/octave cuts: it shows what the settings do, not a measurement.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm run dev` | Web app with hot reload; open it in Chrome and allow MIDI access |
| `npm run electron:dev` | Electron app with hot reload |
| `npm run electron` | Build, then run the Electron app from `dist/` |
| `npm run dist:linux` | Build the Linux installers (AppImage and .deb) into `release/` |
| `npm run dist:win` | Build the Windows installer (`release/Nextone-Editor-Setup-<version>.exe`, unsigned) |
| `npx electron scripts/render-icon.cjs` | Re-render `build/icon.png` from `build/icon.svg` (the app icon) |
| `npm test` | Offline tests: protocol, parameter table, and device logic against a simulated amp |
| `npm run hw [-- <prefix>]` | Read-only check against a connected amp; optionally print values under a prefix |
| `npx tsx scripts/listen.ts [seconds]` | Log front-panel changes, decoded to parameter names |
| `npx tsx scripts/backup.ts [file]` | Save every setting (system, all four TONE SETTING slots, current sound) to `backups/` |
| `npx tsx scripts/restore.ts <file> --dry-run` | Compare a backup with the amp; change nothing |
| `npx tsx scripts/restore.ts <file> --slot N` | Restore TONE SETTING slot N (0 = PANEL); also `--system`, `--current`, `--all` |
| `npx tsx scripts/slot-write-test.ts <file> [slot]` | Zero-risk check of WRITE: writes a slot back onto itself and verifies it |
| `npx tsx scripts/write-test.ts` | Write one value of each encoding to the amp, read it back, then restore the original |

Set `NEXTONE_SELFTEST=1` when starting Electron to run headless: it clicks Connect, prints the
result and exits. Other headless switches (all with a throwaway profile): `NEXTONE_SHOT_DIR=<dir>` (screenshots;
`NEXTONE_SHOT_PAGE=SYSTEM` for one page, `NEXTONE_SHOT_SIZE=<w>x<h>` for the window size), `NEXTONE_UI_KNOBS=1`
(drag and scroll a knob with real mouse input and check the response), `NEXTONE_UI_EQ=1` (work the EQ curve with
real mouse input) and `NEXTONE_UI_RECIPES=1`.

On Linux distributions that restrict unprivileged user namespaces (e.g. Ubuntu 23.10+), Chromium's sandbox can't
start without a setuid `chrome-sandbox`. `npm run electron` detects this and starts with `--no-sandbox`, printing the
one-time `chown`/`chmod` that keeps the sandbox on.

## Linux installers

`npm run dist:linux` builds `release/nextone-editor-<version>-x86_64.AppImage` and
`release/nextone-editor-<version>-amd64.deb` with electron-builder.

- **AppImage**: `chmod +x` it and run it. It uses the static AppImage runtime, so it doesn't need `libfuse2`. Where
  the system blocks Chromium's sandbox, its launcher starts the app with `--no-sandbox`.
- **.deb**: `sudo apt install ./release/nextone-editor-<version>-amd64.deb`. It installs to `/opt/Nextone Editor`,
  adds a menu entry and a `nextone-editor` command, and installs an AppArmor profile (Ubuntu 24.04+) so the sandbox
  stays on.

If the amp's port doesn't show up, check that you can open ALSA MIDI devices (`ls -l /dev/snd/seq`; on some
systems you need to be in the `audio` group).

Only one program can use the amp's MIDI port at a time on Windows, so close the BOSS editor
and any running scripts before connecting.

## Backups

The editor's **Backup** button saves everything to a file, and every connection takes an automatic snapshot (the
last five are kept in the browser's storage). **Restore** compares a backup with the amp and puts back only the parts
you check. Each step is verified and stops on the first mismatch. Backup files hold your sounds, so keep copies
somewhere safe; `backups/` is git-ignored.

## Library

The sidebar's LIBRARY keeps patches on your computer. **Save current** stores the sound you're editing, clicking a
patch loads it (asking first if you have unsaved changes), and the ⋯ menu writes a patch into a TONE SETTING slot,
renames, duplicates, exports or deletes it. **Import** and **Export** use BOSS Tone Studio's `.tsl` format, so
patches move between this editor and the official one; a re-export of an official `.tsl` file is byte-identical.
Offline, loading a patch just sets up the editor, so you can work on sounds without the amp.

## Tone recipes

**RECIPES** applies a tone recipe: a partial patch that sets only the settings that make a tone (channel, gain, EQ,
tubes, effects), with notes on the guitar and playing. The rest of your sound stays, and the changes go in as unsaved
edits: COMPARE shows them, A/B plays the saved version, and **Undo** takes the recipe back.

After applying a recipe, change what you like (front panel or editor) and **Save my tweaks** keeps the recipe with
your changes: as your own copy (MINE) of a built-in, or by updating your own recipe. **Save current as recipe** makes
one from a channel of the sound you're editing (without the channel volume, so applying it doesn't change your
loudness). Recipes export and import as readable `.json` files (format in `src/lib/recipe.ts`).

About 160 built-in recipes "in the style of" well-known artists and songs ship in `src/recipes/`, one file each:
rock and roll, surf, blues, classic and hard rock, metal, funk, country, jazz and fusion, indie and alternative.
Search by artist, song or style ("van halen", "acdc", "surf", "funk", "clean"). To add one, drop a file in that
folder (the tests check that every file is valid).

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
- WRITE (save the current patch into a slot): DT1 `[0, slot]` to `7F000104`; the amp acknowledges with a DT1 for
  that address. Loading a slot: write the slot number to `system.setup.tone_setting`.
- The amp doesn't echo our writes, but it does report linked parameters it updates as a result. For example,
  writing `power_amp_6v6.bias` also updates `lead_tube_6v6.bias` to the same raw value.

This is an independent implementation. It contains no code or assets from BOSS/Roland software.
