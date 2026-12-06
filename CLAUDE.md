# CLAUDE.md

Guide for Claude working on this repo. The README covers commands, the protocol notes and the layout; read it too.

## What this is

An open-source, cross-platform replacement for the BOSS "NEXTONE SPECIAL EDITOR" (a Windows-only app) for the
BOSS Nextone Special guitar amp. It runs as a web app (Web MIDI in Chrome) or an Electron desktop app. Linux is the
main target. The user develops on Windows and Linux; the amp connects over USB MIDI (on Linux the ALSA port is
"NEXTONE MIDI 1", on Windows "NEXTONE 0"/"NEXTONE 1").

## Hard rules

- **Clean room.** This is an independent implementation. Never copy code, images, CSS, layout files or preset data
  from the BOSS/Roland editor into the repo. Protocol facts (addresses, ranges, value labels, the .tsl format) are
  fine; their code and artwork are not. The UI follows the original's *structure*, with our own artwork (cream
  knobs, black panel, amber dials) and no BOSS branding.
- **Never commit** `screenshots/`, `reference/` (screenshots of the original editor), `backups/` (the user's amp
  data) or anything extracted from the original app. All of these are gitignored. Run `git status --short` before
  every commit and stage files by name. Don't use a blind `git add -A`. A mistaken commit of screenshots once had
  to be purged from history.
- Commit when work is done and verified; push only when the user wants it on the other machine.

## Testing against the real amp

The user's sounds took hours to make. Treat the amp's four TONE SETTING slots as precious.

1. Before any test that changes the amp (even only the current sound), back up first:
   `npx tsx scripts/backup.ts backups/<name>.json`.
2. Tell the user and **ask them not to touch the amp** until you say you're done. Their knob changes during a test
   make verification fail and look like bugs (this happened once).
3. Afterwards, verify with `npx tsx scripts/restore.ts <backup> --dry-run` and tell the user they can play again.
4. Never write to a slot except as an exact copy of itself (`scripts/slot-write-test.ts`) unless the user names a
  slot to use. `restore.ts --current` puts the current sound back from a backup.
5. Read-only checks (connect, read, compare) are always fine.

Headless Electron runs (`NEXTONE_SELFTEST=1`, `NEXTONE_SHOT_DIR=…`, `NEXTONE_UI_*_TEST=1`, `NEXTONE_UI_RECIPES=1`,
which runs offline) use a throwaway
profile, so they never touch the real app's library or snapshots. Screenshots of a hidden window can be stale, so
the UI checks also log the page's content as text.

## User preferences (UX)

- Keep features simple. Don't add unrequested locks, banners or restrictions (an A/B "controls locked" mode was
  rejected). Make actions recoverable instead.
- Ask for confirmation only when something would actually be lost: loading over unsaved edits, or overwriting a
  slot. Never preselect a destructive target (e.g. a slot in the WRITE dialog).
- Plain, direct explanations. The user is technical and plays guitar; they care about their sounds.

## Stack and commands

TypeScript, Vite, Vitest, Electron 45, Web MIDI. Node scripts use `@julusian/midi` (RtMidi). A Python copy of the
protocol library (`nextone/`, CLI `python -m nextone`) is kept as a terminal test tool.

- `npm test`: all offline tests (protocol, params, display, device, store, backup, library, compare) against
  `FakeAmp`, a simulated amp. Pass `{ sendInterval: 0 }` when connecting to it in tests.
- `npm run typecheck`, `npm run build`, `npx tsc -p electron`
- `npm run dist:linux`: AppImage + .deb into `release/` (gitignored) via electron-builder (config in package.json
  `build`; icon is our own `build/icon.svg`, rendered to `build/icon.png` with
  `npx electron scripts/render-icon.cjs`).
- `npm run dist:win`: unsigned NSIS installer into `release/` (same config).
- `npm run electron` / `npm run electron:dev`: these go through `scripts/electron-run.ts`, which adds
  `--no-sandbox` only where Linux blocks Chromium's sandbox (Ubuntu 23.10+ AppArmor), with a printed note.
- Hardware scripts: `npm run hw`, `scripts/listen.ts`, `scripts/write-test.ts`, `scripts/backup.ts`,
  `scripts/restore.ts`, `scripts/slot-write-test.ts`

## Architecture

- `src/lib/protocol.ts`: Roland SysEx RQ1/DT1, model `00 00 00 57`. Addresses are 7-bit bytes; do arithmetic on
  `toLinear()` values.
- `src/lib/params.ts`: the parameter table (2107 params; display value = raw − ofs). `system.setup.tone_setting` is
  write-only (selects the TONE SETTING).
- `src/lib/display.ts`: value labels and formats (Hz lists, half-dB, reverb time, effect names), plus parsing.
- `src/lib/device.ts`: the `Nextone` class: editor handshake (communication mode on at connect, off at close),
  serialized requests, `onParamChange` for front-panel changes, `writePatch(slot)` (WRITE, acknowledged by the
  amp), `writeLeaf` (one message per block).
- `src/lib/backup.ts`: backups, `applyValues` (verified, block writes, multi-pass for linked params), restore.
- `src/lib/library.ts`: library patches = the 18 blocks the official editor uses; BOSS Tone Studio `.tsl`
  import/export (byte-identical round trip).
- `src/lib/describe.ts`: readable setting names for Compare.
- `src/lib/recipe.ts`: tone recipes (partial patches, readable JSON with shown-text values), `recipeFromSound`.
  Built-in recipes are `src/recipes/*.json` (all must parse; names say "in the style of").
- `src/ui/store.ts`: `AmpStore`, the UI state synced with the amp: coalesced writes, dirty tracking, active-slot
  detection on connect, saved-version baseline, A/B, slots, library.
- `src/lib/eq-curve.ts` / `src/ui/peq-graph.ts`: the paragraphic EQ (response curve with draggable band points) on
  the CH EQs and the SYSTEM EQ (not on CHARACTER SHAPE, whose cuts the UI doesn't show). Shelf frequencies and cut
  slopes are assumptions. Shared with the Katana editor (`../katana-tone-studio`): keep the files identical.
- `src/ui/knob-feel.ts`: how knobs respond to drag and wheel (fine when slow, dead zone, hysteresis);
  `onWheelSteps` in `controls.ts` is the shared wheel handler (keeps page scrolling working). Shared with the Katana
  editor.
- `src/ui/app.ts` (layout), `controls.ts` (knob, dial, fader, switches), `slots.ts` (TONE SETTING sidebar, WRITE),
  `library.ts` (librarian), `backup.ts` (Backup/Restore, automatic snapshots), `compare.ts`, `recipes.ts`
  (RECIPES dialog, the user's recipe book, Save my tweaks), `dialog.ts`
- `electron/main.ts`: grants MIDI only to the app's own page; headless self-test and screenshot helpers.

Amp behaviors worth knowing: it doesn't echo writes, but it reports linked parameters it changes itself; some
knobs move several parameters (the front-panel BOOST knob, `ch_special.*_boost`, also sets the boost type and
gain: writing it together with `*_ch.boost_type` makes them override each other, so recipes never write both; in the
user's backup a high REVERB knob also went with HALL, unconfirmed); of the 21 boost types in the table the amp
has only 11 and silently drops writes of the others (`BOOST_TYPES_IGNORED` in display.ts, tested on the amp; the
first DISTORTION, 11, is ignored, 15 is the real one; no fuzz); only the 18 "editor" blocks matter (`power_amp_*`, `power_amp_eq_*`, the old
channel EQ and `knob` are legacy duplicates the amp maintains).

## Status

Done and verified on the amp: reading/writing parameters, front-panel sync, the full editor UI (front panel,
PRE AMP/EQUALIZER/EFFECT/POWER AMP pages, SYSTEM settings), tone stacks, TONE SETTING sidebar with WRITE, backup and
restore (with automatic snapshots), the librarian with `.tsl`, Compare with per-setting revert, and A/B (a plain
toggle; touching a control while on the saved version returns to the edits).

Not yet verified or open:
- Writing a **library patch into a slot** on the real amp (it uses the verified WRITE path).
- Which delay settings belong only to SDE-3000 (currently grayed out for other delay types; a guess), and spring
  sens visibility.
- Closing the window while A/B is on the saved version may not restore the edits in time.
- Electron on Linux: the sandbox launcher is untested on real Linux; MIDI access needs the user in the `audio` group.
- Linux packaging: the AppImage runs on Ubuntu 26.04 (self-test reached Web MIDI); the .deb is built but not yet
  installed and tried.
- Ideas not started: INITIALIZE (command `7F000106`) and presets. The official
  presets are BOSS content; users can import their own `.tsl` files instead.
- Tone recipes (`TODO.md`): steps 1 and 2 are built (format/apply/undo, Save my tweaks, 157 searchable built-ins).
  The user finds them close to the artists as drafted, so no recipe is marked draft. "Did not take" on
  `lead_ch.boost_type` had two causes, both fixed: the BOOST knob also sets the type, and recipes used types the amp
  doesn't have. Delay-time, tremolo and reverb-heavy recipes work on the amp. Still to check: boost type names
  against the official editor's menu. Recipes with an exact delay time or tremolo set those settings directly and
  leave the DELAY knob alone. Chorus (the amp has none) is the delay set up as one, the user's trick: SDE-3000,
  ~12 ms, feedback 0, modulation on with high depth (tag "chorus").
  The JSON files in `src/recipes/` are the source of truth; edit them directly. When the user tunes one, they save
  it with Save my tweaks and export it, and the file replaces the built-in (notes end "Tuned by ear on the amp.").
  Tuned so far: Cliffs of Dover, Master of Puppets. Next: grow the library toward a few hundred. The "Ask AI" box is
  tabled (design in `TODO.md`). Recipes for the Katana editor (`../katana-tone-studio`) should share the design.
