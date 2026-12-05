/**
 * Electron shell. The renderer is the same web app as the browser build and
 * talks to the amp through Chromium's Web MIDI; this process only opens the
 * window and grants MIDI + SysEx permission to the app's own page.
 *
 * Env:
 *   VITE_DEV_SERVER_URL  load from the Vite dev server instead of dist/
 *   NEXTONE_SELFTEST=1   headless: click Connect, print the result, exit
 *   NEXTONE_SHOT_DIR=dir headless: save a PNG of each tab into dir, exit
 *   NEXTONE_UI_RECIPES=1 headless: apply and undo a recipe through the RECIPES dialog (works offline;
 *                        with NEXTONE_SHOT_DIR it also saves PNGs of the dialogs)
 *                        (after connecting, if NEXTONE_SELFTEST is also set)
 */

import { app, BrowserWindow, session } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const devUrl = process.env.VITE_DEV_SERVER_URL;
const selftest = process.env.NEXTONE_SELFTEST === '1';
const shotDir = process.env.NEXTONE_SHOT_DIR;
const headless = selftest || !!shotDir || process.env.NEXTONE_UI_RECIPES === '1';
// Headless test runs get a throwaway profile so they never touch the real
// app's library, snapshots or settings.
if (headless) app.setPath('userData', path.join(os.tmpdir(), `nextone-editor-test-${process.pid}`));
const MIDI_PERMISSIONS = new Set(['midi', 'midiSysex']);
// The app icon for dev runs. Installed builds get it from the executable instead.
const devIcon = path.join(here, '..', 'build', 'icon.png');

/** True if `url` belongs to this app (the dev server or the bundled files). */
function isAppUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return devUrl ? new URL(url).origin === new URL(devUrl).origin : new URL(url).protocol === 'file:';
  } catch {
    return false;
  }
}

function setUpPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(MIDI_PERMISSIONS.has(permission) && isAppUrl(details.requestingUrl));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return MIDI_PERMISSIONS.has(permission) && isAppUrl(requestingOrigin);
  });
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 900,
    show: !headless,
    title: 'Nextone Editor',
    ...(existsSync(devIcon) ? { icon: devIcon } : {}),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: !headless },
  });

  // Keep the window on the app; never open other pages inside it.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });

  if (headless) win.webContents.on('console-message', (e) => console.log(`[page] ${e.message}`));
  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(path.join(here, '..', 'dist', 'index.html'));

  if (headless) {
    let ok = true;
    try {
      if (selftest) ok = await runSelftest(win);
    if (ok && process.env.NEXTONE_UI_LIBRARY_TEST === '1') ok = await runLibraryFlow(win);
    if (ok && process.env.NEXTONE_UI_COMPARE === '1') ok = await runCompareCheck(win);
    if (ok && process.env.NEXTONE_UI_AB_TEST === '1') ok = await runAbFlow(win);
    if (ok && process.env.NEXTONE_UI_RECIPES === '1') ok = await runRecipesFlow(win);
      if (shotDir) await saveScreenshots(win, shotDir);
    } catch (e) {
      console.error(`headless run failed: ${(e as Error).message}`);
      ok = false;
    }
    app.exit(ok ? 0 : 1);
  }
}

/** Click Connect and report the status the page shows. */
async function runSelftest(win: BrowserWindow): Promise<boolean> {
  const result: { ok: boolean; text: string } = await win.webContents.executeJavaScript(`
    new Promise((resolve) => {
      const status = document.querySelector('.status');
      const button = document.querySelector('.btn.primary');
      if (!status || !button) throw new Error('connect button or status not found');
      button.click();
      const t0 = Date.now();
      const poll = setInterval(() => {
        const state = ['connected', 'error'].find((s) => status.classList.contains(s));
        if (state || Date.now() - t0 > 20000) {
          clearInterval(poll);
          resolve({ ok: state === 'connected', text: (state ? '' : 'timed out: ') + status.textContent });
        }
      }, 100);
    })
  `);
  console.log(`selftest ${result.ok ? 'PASSED' : 'FAILED'}: ${result.text}`);
  return result.ok;
}

/**
 * Library flow through the real UI (needs a connected amp): save the current
 * sound, nudge Bass one step, load the saved patch back (it must ask first),
 * and check Bass is restored. Then click the loaded slot: it must not ask.
 */
async function runLibraryFlow(win: BrowserWindow): Promise<boolean> {
  const result: { ok: boolean; log: string[] } = await win.webContents.executeJavaScript(`
    (async () => {
      const log = [];
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(100); } return true; };
      const edited = () => !document.querySelector('.edited-badge').hidden;
      const bass = () => [...document.querySelectorAll('.amp .knob-dial')].find((d) => d.getAttribute('aria-label') === 'Bass');
      const dialogTitle = () => document.querySelector('dialog[open] .modal-title')?.textContent ?? null;
      await until(() => document.querySelector('.snap-note')?.textContent); // automatic snapshot done
      const active = document.querySelector('.slot-row.active .slot-label')?.textContent ?? 'none';
      log.push('1. after connect: active slot ' + active + ', EDITED ' + (edited() ? 'shown' : 'hidden'));
      const activeRow0 = document.querySelector('.slot-row.active');
      let askedClean = 'no active slot';
      if (activeRow0) {
        activeRow0.click();
        askedClean = (await until(() => dialogTitle(), 1500)) ? 'asked "' + dialogTitle() + '"' : 'did not ask (nothing unsaved)';
        document.querySelector('dialog[open] .btn')?.click();
      }
      log.push('1b. clicked the loaded TONE SETTING with nothing unsaved: ' + askedClean);

      document.querySelector('.library-tools .btn').click();
      await until(() => document.querySelector('dialog[open] .name-input'));
      const name = document.querySelector('dialog[open] .name-input').value;
      document.querySelector('dialog[open] .btn.primary').click();
      await until(() => document.querySelector('.library-row'));
      log.push('2. saved "' + name + '" to the library; EDITED ' + (edited() ? 'shown' : 'hidden'));

      const before = Number(bass().getAttribute('aria-valuenow'));
      bass().focus();
      bass().dispatchEvent(new KeyboardEvent('keydown', { key: before < 100 ? 'ArrowUp' : 'ArrowDown', bubbles: true }));
      await wait(600);
      const nudged = Number(bass().getAttribute('aria-valuenow'));
      log.push('3. nudged Bass ' + before + ' -> ' + nudged + '; EDITED ' + (edited() ? 'shown' : 'hidden'));

      document.querySelector('.library-load').click();
      const asked = await until(() => dialogTitle(), 3000);
      log.push('4. clicked the library patch: ' + (asked ? 'asked "' + dialogTitle() + '"' : 'did NOT ask'));
      if (asked) document.querySelector('dialog[open] .btn.primary').click();
      await until(() => Number(bass().getAttribute('aria-valuenow')) === before && !edited(), 15000);
      const after = Number(bass().getAttribute('aria-valuenow'));
      log.push('5. after loading: Bass ' + after + ', EDITED ' + (edited() ? 'shown' : 'hidden'));

      const activeRow = document.querySelector('.slot-row.active');
      let askedSlot = 'no active slot to click';
      if (activeRow) {
        activeRow.click();
        askedSlot = (await until(() => dialogTitle(), 1500)) ? 'asked "' + dialogTitle() + '"' : 'did not ask';
        document.querySelector('dialog[open] .btn')?.click(); // cancel if it did
      }
      log.push('6. clicked the TONE SETTING row: ' + askedSlot);
      const ok = asked && after === before && nudged !== before && !edited() && !askedClean.startsWith('asked');
      return { ok, log };
    })()
  `);
  result.log.forEach((l) => console.log(l));
  console.log(`library flow ${result.ok ? 'PASSED' : 'FAILED'}`);
  return result.ok;
}

/**
 * A/B through the real UI (needs a connected amp): nudge Bass one step, A/B to
 * the saved version, check, switch back, check, then undo the nudge.
 */
async function runAbFlow(win: BrowserWindow): Promise<boolean> {
  const r: { ok: boolean; log: string[] } = await win.webContents.executeJavaScript(`
    (async () => {
      const log = [];
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(100); } return true; };
      const bass = () => [...document.querySelectorAll('.amp .knob-dial')].find((d) => d.getAttribute('aria-label') === 'Bass');
      const bassValue = () => Number(bass().getAttribute('aria-valuenow'));
      const ab = () => document.querySelector('.ab-btn');
      await until(() => document.querySelector('.snap-note')?.textContent);
      log.push('1. after connect: active slot ' + (document.querySelector('.slot-row.active .slot-label')?.textContent ?? 'none'));
      const original = bassValue();
      const key = original < 100 ? 'ArrowUp' : 'ArrowDown';
      const undo = original < 100 ? 'ArrowDown' : 'ArrowUp';
      bass().focus();
      bass().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await wait(700);
      const edited = bassValue();
      log.push('2. nudged Bass ' + original + ' -> ' + edited);
      ab().click();
      await until(() => ab().textContent === 'A · SAVED');
      const savedBass = bassValue();
      log.push('3. A/B on saved: Bass ' + savedBass + ', banner ' + (document.querySelector('.ab-banner') ? 'present' : 'none') + ', sidebar locked ' + document.querySelector('.sidebar').inert);
      // Nudge the other way while on the saved version: the result must be saved - 1,
      // applied to the edits (so different from both the edits and the saved value).
      bass().focus();
      bass().dispatchEvent(new KeyboardEvent('keydown', { key: undo, bubbles: true }));
      await until(() => ab().textContent === 'A/B' && bassValue() !== savedBass);
      await wait(700);
      const touched = bassValue();
      log.push('4. nudged Bass the other way while on saved: button "' + ab().textContent + '", Bass ' + touched + ' (expected ' + (savedBass - (edited - original)) + ')');
      bass().focus();
      bass().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await wait(900);
      log.push('5. one step back: Bass ' + bassValue() + ' (original ' + original + ')');
      const ok = savedBass === original && edited !== original && touched === savedBass - (edited - original) && ab().textContent === 'A/B' && bassValue() === original && !document.querySelector('.ab-banner');
      return { ok, log };
    })()
  `);
  r.log.forEach((l) => console.log(l));
  console.log(`A/B flow ${r.ok ? 'PASSED' : 'FAILED'}`);
  return r.ok;
}

/** Read-only: open Compare and report what it lists. Changes nothing. */
async function runCompareCheck(win: BrowserWindow): Promise<boolean> {
  const out: string[] = await win.webContents.executeJavaScript(`
    (async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const t0 = Date.now();
      while (!document.querySelector('.snap-note')?.textContent && Date.now() - t0 < 20000) await wait(100);
      const lines = ['sidebar active slot: ' + (document.querySelector('.slot-row.active .slot-label')?.textContent ?? 'none') +
        ', EDITED ' + (document.querySelector('.edited-badge').hidden ? 'hidden' : 'shown')];
      document.querySelector('.compare-btn').click();
      const t1 = Date.now();
      while (/Reading|Finding|^$/.test(document.querySelector('dialog[open] .modal-text')?.textContent ?? '') && Date.now() - t1 < 10000) await wait(100);
      const sel = document.querySelector('dialog[open] .compare-target');
      lines.push('compare with: ' + sel.options[sel.selectedIndex]?.text + ' (' + sel.options.length + ' choices)');
      lines.push(document.querySelector('dialog[open] .modal-text').textContent);
      for (const el of document.querySelectorAll('dialog[open] .compare-section, dialog[open] .compare-row')) {
        lines.push(el.classList.contains('compare-section') ? '  [' + el.textContent + ']' :
          '    ' + [...el.querySelectorAll('span')].map((s) => s.textContent).join(' '));
      }
      return lines;
    })()
  `);
  out.forEach((l) => console.log(l));
  return true;
}

/**
 * Recipes flow through the real UI: open RECIPES, search, apply the first
 * match, check the knobs and EDITED, nudge a knob and save the tweaks, look at its details, undo. Offline it
 * only changes the editor; connected, it changes the current sound (back it up first).
 */
async function runRecipesFlow(win: BrowserWindow): Promise<boolean> {
  const step = (js: string) => win.webContents.executeJavaScript(`(async () => { ${js} })()`);
  const shot = async (name: string) => {
    if (!shotDir) return;
    mkdirSync(shotDir, { recursive: true });
    const file = path.join(shotDir, name);
    // A hidden window sometimes never delivers a frame; the steps log the page as text anyway.
    const img = await Promise.race([freshCapture(win), new Promise<null>((r) => setTimeout(() => r(null), 5000))]);
    if (img) {
      writeFileSync(file, img.toPNG());
      console.log(`saved ${file}`);
    } else console.log(`no frame for ${name} (hidden window); skipped`);
  };
  const helpers = `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(100); } return true; };
    const edited = () => !document.querySelector('.edited-badge').hidden;
    const knob = (label) => [...document.querySelectorAll('.amp .knob-dial')].find((d) => d.getAttribute('aria-label') === label)?.getAttribute('aria-valuenow');
    const text = (sel) => document.querySelector(sel)?.textContent.replace(/\\s+/g, ' ').trim() ?? '';
  `;
  const log: string[] = [];
  const push = log.push.bind(log);
  log.push = (...lines: string[]) => {
    lines.forEach((l) => console.log(l));
    return push(...lines);
  };
  log.push(
    await step(`${helpers}
      document.querySelector('.recipes-btn').click();
      await until(() => document.querySelector('.recipe-row'));
      const names = [...document.querySelectorAll('.recipe-name')].map((n) => n.textContent);
      return '1. RECIPES lists ' + names.length + ': ' + names.join(' | ') + '; EDITED ' + (edited() ? 'shown' : 'hidden');
    `),
  );
  await shot('recipes-1-list.png');
  log.push(
    await step(`${helpers}
      const s = document.querySelector('.recipe-search');
      s.value = 'knopfler sultans';
      s.dispatchEvent(new Event('input'));
      const names = [...document.querySelectorAll('.recipe-name')].map((n) => n.textContent);
      const before = 'Treble ' + knob('Treble');
      document.querySelector('.recipe-apply').click();
      await until(() => /Applied|already|Couldn/.test(text('.recipe-status')));
      return '2. search "knopfler sultans": ' + names.join(' | ') + '; applied: "' + text('.recipe-status') + '"; ' + before + ' -> ' + knob('Treble') + '; EDITED ' + (edited() ? 'shown' : 'hidden') + '; undo button "' + text('.modal-actions .btn:not([hidden]):nth-last-child(2)') + '"';
    `),
  );
  await shot('recipes-2-applied.png');
  log.push(
    await step(`${helpers}
      const tweakBtn = () => [...document.querySelectorAll('dialog[open] .modal-actions .btn')].find((b) => b.textContent === 'Save my tweaks');
      const hiddenBefore = tweakBtn().hidden;
      const treble = [...document.querySelectorAll('.amp .knob-dial')].find((d) => d.getAttribute('aria-label') === 'Treble');
      treble.focus();
      treble.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      await until(() => !tweakBtn().hidden, 5000);
      const shownAfter = !tweakBtn().hidden;
      tweakBtn().click();
      await until(() => /tweaks|Couldn/.test(text('.recipe-status')));
      const mine = [...document.querySelectorAll('.recipe-row')].filter((r) => r.querySelector('.recipe-mine')).map((r) => r.querySelector('.recipe-name').firstChild.textContent);
      return '2b. tweak: button ' + (hiddenBefore ? 'hidden' : 'SHOWN') + ' before, ' + (shownAfter ? 'shown' : 'HIDDEN') + ' after nudging Treble to ' + knob('Treble') + '; "' + text('.recipe-status') + '"; MINE: ' + mine.join(' | ') + '; button now ' + (tweakBtn().hidden ? 'hidden' : 'SHOWN');
    `),
  );
  log.push(
    await step(`${helpers}
      document.querySelector('.recipe-info').click();
      await until(() => document.querySelector('.recipe-setting'));
      const dlgs = document.querySelectorAll('dialog[open]');
      const top = dlgs[dlgs.length - 1];
      const rows = [...top.querySelectorAll('.recipe-setting')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim() + (r.classList.contains('same') ? ' (same)' : ''));
      return '3. details "' + top.querySelector('.modal-title').textContent + '": ' + top.querySelector('.modal-text:not(.recipe-notes)').textContent + ' ' + rows.slice(0, 6).join(' | ');
    `),
  );
  await shot('recipes-3-details.png');
  log.push(
    await step(`${helpers}
      const dlgs = document.querySelectorAll('dialog[open]');
      dlgs[dlgs.length - 1].querySelector('.btn.primary').click();
      await wait(200);
      const undo = [...document.querySelectorAll('dialog[open] .modal-actions .btn')].find((b) => b.textContent.startsWith('Undo'));
      if (!undo) return '4. no Undo button';
      undo.click();
      await until(() => /Took back|Couldn/.test(text('.recipe-status')));
      return '4. undo: "' + text('.recipe-status') + '"; Treble ' + knob('Treble') + '; EDITED ' + (edited() ? 'shown' : 'hidden');
    `),
  );
  return !log.some((l) => /Couldn|no Undo|SHOWN|HIDDEN/.test(l));
}

/** A hidden window may hand back an old frame; force a repaint and give it a moment first. */
async function freshCapture(win: BrowserWindow) {
  win.webContents.invalidate();
  await new Promise((r) => setTimeout(r, 400));
  return win.webContents.capturePage();
}

/** Save one PNG per tab. */
async function saveScreenshots(win: BrowserWindow, dir: string) {
  mkdirSync(dir, { recursive: true });
  await new Promise((r) => setTimeout(r, 500)); // let the hidden window repaint after connecting
  const count: number = await win.webContents.executeJavaScript(`document.querySelectorAll('[role="tab"], .menu-btn').length`);
  for (let i = 0; i < count; i++) {
    const name: string = await win.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const t = document.querySelectorAll('[role="tab"], .menu-btn')[${i}];
        t.click();
        const label = document.querySelectorAll('[role="tab"], .menu-btn')[${i}].textContent;
        setTimeout(() => resolve(label), 250);
      })
    `);
    const file = path.join(dir, `${i + 1}-${name.split(' ')[0].toLowerCase()}.png`);
    writeFileSync(file, (await freshCapture(win)).toPNG());
    console.log(`saved ${file}`);
  }
  // Fill a test library through the UI (throwaway profile), then capture the library.
  if (process.env.NEXTONE_SHOT_LIBRARY === '1') {
    await win.webContents.executeJavaScript(`
      (async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (const name of ['Clean sparkle', 'Crunch rhythm', 'Lead solo']) {
          const save = document.querySelector('.library-tools .btn');
          save.click();
          await wait(300);
          const input = document.querySelector('dialog[open] .name-input');
          input.value = name;
          input.dispatchEvent(new Event('input'));
          document.querySelector('dialog[open] .btn.primary').click();
          await wait(300);
        }
      })()
    `);
    const file = path.join(dir, `${count + 1}-library.png`);
    writeFileSync(file, (await freshCapture(win)).toPNG());
    console.log(`saved ${file}`);
  }
  // The WRITE dialog, opened but never submitted.
  const opened: boolean = await win.webContents.executeJavaScript(`
    new Promise((resolve) => {
      const b = document.querySelector('.write-btn');
      if (!b || b.disabled) return resolve(false);
      b.click();
      setTimeout(() => resolve(true), 250);
    })
  `);
  if (opened) {
    const file = path.join(dir, `${count + 1}-write-dialog.png`);
    writeFileSync(file, (await freshCapture(win)).toPNG());
    console.log(`saved ${file}`);
  }
  // The Restore dialog: it compares a snapshot with the amp (read-only). Nothing is checked or restored.
  const restoreOpened: boolean = await win.webContents.executeJavaScript(`
    new Promise((resolve) => {
      document.querySelector('dialog[open] .btn')?.click(); // close the WRITE dialog (Cancel)
      const b = [...document.querySelectorAll('.appbar .btn')].find((x) => x.textContent === 'Restore');
      if (!b || b.disabled) return resolve(false);
      setTimeout(() => {
        b.click();
        const t0 = Date.now();
        const poll = setInterval(() => {
          if (document.querySelector('.restore-part') || Date.now() - t0 > 60000) {
            // Hidden windows can capture a stale frame, so also report the dialog's content as text.
            const rows = [...document.querySelectorAll('.restore-part')].map(
              (r) => r.textContent.replace(/\\s+/g, ' ').trim() + (r.querySelector('input').disabled ? ' [grayed out]' : ' [checkable]'),
            );
            console.log('restore dialog after ' + (Date.now() - t0) + ' ms: ' + rows.join(' | '));
            clearInterval(poll);
            setTimeout(() => resolve(true), 200);
          }
        }, 200);
      }, 6000); // let the automatic snapshot finish first
    })
  `);
  if (restoreOpened) {
    const file = path.join(dir, `${count + 2}-restore-dialog.png`);
    writeFileSync(file, (await freshCapture(win)).toPNG());
    console.log(`saved ${file}`);
  }
}

// One copy at a time: a second one would wait seconds on the first one's profile (a blank window) and two
// editors would talk to the amp at once. Launching again brings the open window to the front instead.
// Headless test runs have their own profile and skip this.
if (!headless && !app.requestSingleInstanceLock()) {
  console.log('Nextone Editor is already running; switching to that window.');
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

app.whenReady().then(async () => {
  if (!headless && !app.hasSingleInstanceLock()) return;
  setUpPermissions();
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
