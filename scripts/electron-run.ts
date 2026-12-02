/**
 * Start the built Electron app (dist/), adding --no-sandbox only where the
 * Chromium sandbox can't start (see electron-sandbox.ts).
 *
 *   npm run electron
 */

import { spawn } from 'node:child_process';
import electronPath from 'electron';
import { sandboxArgs } from './electron-sandbox';

const bin = electronPath as unknown as string;
const child = spawn(bin, ['.', ...sandboxArgs(bin), ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
