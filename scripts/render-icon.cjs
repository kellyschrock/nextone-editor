/**
 * Render build/icon.svg to build/icon.png (512 px, used by electron-builder for
 * the Windows .ico and Linux icons).
 *
 *   npx electron scripts/render-icon.cjs
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'build');
const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true },
  });
  const html = `<!DOCTYPE html><html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 500));
  let img = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  if (img.getSize().width !== 512) img = img.resize({ width: 512, height: 512, quality: 'best' });
  fs.writeFileSync(path.join(dir, 'icon.png'), img.toPNG());
  console.log(`wrote ${path.join(dir, 'icon.png')}`);
  app.exit(0);
});
