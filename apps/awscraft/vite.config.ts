import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Static, offline build: every asset (AWS sprites, fonts) is bundled; nothing is fetched from a CDN at run time.
export default defineConfig({
  plugins: [react()],
  cacheDir: '../../.tmp/vite-awscraft',
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: { port: 5182, strictPort: true },
  preview: { port: 4182, strictPort: true },
});
