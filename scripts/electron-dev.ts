/**
 * Electron dev mode: start the Vite dev server (hot reload), compile the
 * Electron main process, and launch Electron pointed at the dev server.
 *
 *   npm run electron:dev
 */

import { spawn, spawnSync } from 'node:child_process';
import electronPath from 'electron';
import { createServer } from 'vite';
import { sandboxArgs } from './electron-sandbox';

const tsc = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'electron'], { stdio: 'inherit' });
if (tsc.status !== 0) process.exit(tsc.status ?? 1);

const server = await createServer();
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('Vite did not report a local URL');
server.printUrls();

const bin = electronPath as unknown as string;
const child = spawn(bin, ['.', ...sandboxArgs(bin)], {
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
