/**
 * Decide whether Electron's Chromium sandbox can start on this machine.
 *
 * On Linux, Chromium sandboxes with unprivileged user namespaces. Some
 * distributions restrict those (e.g. Ubuntu 23.10+ via AppArmor); Chromium
 * then needs node_modules/electron/dist/chrome-sandbox to be setuid root,
 * which npm can't do. In that case we start Electron with --no-sandbox and
 * say so, instead of failing with the "SUID sandbox helper" error.
 */

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const readFlag = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
};

/** Extra Electron arguments for this machine ([] when the sandbox works). */
export function sandboxArgs(electronBinary: string): string[] {
  if (process.platform !== 'linux') return [];
  const helper = path.join(path.dirname(electronBinary), 'chrome-sandbox');
  try {
    const st = statSync(helper);
    if (st.uid === 0 && (st.mode & 0o4000) !== 0) return []; // setuid helper is set up
  } catch {
    /* no helper: rely on user namespaces */
  }
  const usernsBlocked =
    readFlag('/proc/sys/kernel/unprivileged_userns_clone') === '0' ||
    readFlag('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1';
  if (!usernsBlocked) return [];
  console.warn(
    'Note: this system blocks the Chromium sandbox for unprivileged apps, so Electron is starting with --no-sandbox.\n' +
      `      To keep the sandbox on, run once:  sudo chown root:root ${helper} && sudo chmod 4755 ${helper}\n` +
      '      (npm install resets this; the editor only loads its own local page either way.)',
  );
  return ['--no-sandbox'];
}
