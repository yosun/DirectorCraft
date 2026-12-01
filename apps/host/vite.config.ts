import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { falCspPlugin } from './src/csp';

export default defineConfig({
  // DC_ALLOW_FAL=1 (opt-in, default off): the built page carries a policy that also lets it reach fal.ai, for running the Art Studio from a local preview.
  // Without it the build has no policy of its own and the deployed header (infra, owner decision G-RTS-90) is the only one. See src/csp.ts.
  plugins: [react(), falCspPlugin(process.env.DC_ALLOW_FAL === '1')],
  cacheDir: '../../.tmp/vite',
  // Root-hosted: absolute asset URLs keep nested client routes (/aws/fixture) loading /assets/*, not /aws/assets/*.
  base: '/',
  // DC_MANIFEST=1 (check:bundle, own outDir only) emits the chunk graph; the deployed dist never contains it.
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', manifest: process.env.DC_MANIFEST === '1' },
  server: { port: 5173, strictPort: false },
});
