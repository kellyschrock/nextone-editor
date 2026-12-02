import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths so the same build loads from file:// in Electron.
  base: './',
  build: { outDir: 'dist' },
});
