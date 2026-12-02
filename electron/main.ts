/**
 * Electron shell. The renderer is the same web app as the browser build and
 * talks to the amp through Chromium's Web MIDI; this process only opens the
 * window and grants MIDI + SysEx permission to the app's own page.
 *
 * Env:
 *   VITE_DEV_SERVER_URL  load from the Vite dev server instead of dist/
 *   NEXTONE_SELFTEST=1   headless: click Connect, print the result, exit
 *   NEXTONE_SHOT_DIR=dir headless: save a PNG of each tab into dir, exit
 *                        (after connecting, if NEXTONE_SELFTEST is also set)
 */

import { app, BrowserWindow, session } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const devUrl = process.env.VITE_DEV_SERVER_URL;
const selftest = process.env.NEXTONE_SELFTEST === '1';
const shotDir = process.env.NEXTONE_SHOT_DIR;
const headless = selftest || !!shotDir;
const MIDI_PERMISSIONS = new Set(['midi', 'midiSysex']);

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
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });

  // Keep the window on the app; never open other pages inside it.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });

  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(path.join(here, '..', 'dist', 'index.html'));

  if (headless) {
    let ok = true;
    try {
      if (selftest) ok = await runSelftest(win);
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
    writeFileSync(file, (await win.webContents.capturePage()).toPNG());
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
    writeFileSync(file, (await win.webContents.capturePage()).toPNG());
    console.log(`saved ${file}`);
  }
}

app.whenReady().then(async () => {
  setUpPermissions();
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
