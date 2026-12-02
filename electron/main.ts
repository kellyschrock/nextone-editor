/**
 * Electron shell. The renderer is the same web app as the browser build and
 * talks to the amp through Chromium's Web MIDI; this process only opens the
 * window and grants MIDI + SysEx permission to the app's own page.
 *
 * Env:
 *   VITE_DEV_SERVER_URL  load from the Vite dev server instead of dist/
 *   NEXTONE_SELFTEST=1   headless: click Connect, print the result, exit
 */

import { app, BrowserWindow, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const devUrl = process.env.VITE_DEV_SERVER_URL;
const selftest = process.env.NEXTONE_SELFTEST === '1';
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
    width: 1200,
    height: 800,
    show: !selftest,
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

  if (selftest) await runSelftest(win);
}

/** Click "Connect to amp" in the test page and report what it shows. */
async function runSelftest(win: BrowserWindow) {
  const result: { ok: boolean; text: string } = await win.webContents.executeJavaScript(`
    new Promise((resolve) => {
      const status = document.querySelector('#status');
      document.querySelector('#connect').click();
      const t0 = Date.now();
      const poll = setInterval(() => {
        const text = status.textContent || '';
        const done = status.className === 'error' || /values read/.test(text);
        if (done || Date.now() - t0 > 20000) {
          clearInterval(poll);
          resolve({ ok: done && status.className !== 'error', text: done ? text : 'timed out: ' + text });
        }
      }, 100);
    })
  `);
  console.log(`selftest ${result.ok ? 'PASSED' : 'FAILED'}: ${result.text}`);
  app.exit(result.ok ? 0 : 1);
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
