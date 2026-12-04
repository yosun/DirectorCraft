import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Static, offline build: every asset (performer model, fonts) is bundled; nothing is fetched from a CDN at run time.
export default defineConfig({
  plugins: [react()],
  cacheDir: '../../.tmp/vite-filmcraft',
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: { port: 5181, strictPort: true },
  preview: { port: 4181, strictPort: true },
});
