import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { helperFilePlugin } from './scripts/helper-file';
import { accountCspPlugin, falCspPlugin } from './src/csp';

// 3D objects (packages/addon-art/src/ai3dObjects.ts) and AI Render's video step call AI3D through this path. AI3D sends no cross-origin headers, so a web page cannot call
// api.ai3d.dev itself; the local dev and preview servers forward /ai3d to it instead. Cookies and the page's origin are not forwarded: the
// person's own AI3D key travels in the Authorization header. The deployed site is static and has no such path.
const ai3dProxy = {
  '/ai3d': {
    target: 'https://api.ai3d.dev',
    changeOrigin: true,
    secure: true,
    rewrite: (path: string) => path.replace(/^\/ai3d/, ''),
    configure: (proxy: { on(event: 'proxyReq', fn: (req: { removeHeader(name: string): void }) => void): void }) => {
      proxy.on('proxyReq', (req) => {
        for (const h of ['origin', 'referer', 'cookie']) req.removeHeader(h);
      });
    },
  },
};

export default defineConfig(({ command }) => ({
  // DC_ALLOW_FAL=1 (opt-in, default off): the built page carries a policy that also lets it reach fal.ai, for running the Art Studio from a local preview.
  // DC_ALLOW_ACCOUNTS=1 (opt-in, default off): the built page carries a policy for the sign-in service (Clerk) and fal's media host, for trying accounts from a local preview.
  // It replaces the fal-only policy when both are set: two meta policies would only intersect, and each would block what the other lets through.
  // helperFilePlugin: every build also writes crew-bridge.mjs and crew-bridge.mjs.sha256 (from scripts/crew-bridge.mjs) at the site root, for the CrewCraft helper download.
  // Without either flag the build has no policy of its own and the deployed header (infra, owner decision G-RTS-90) is the only one. See src/csp.ts.
  plugins: [react(), helperFilePlugin(), process.env.DC_ALLOW_ACCOUNTS === '1' ? accountCspPlugin(true, process.env.VITE_CLERK_PUBLISHABLE_KEY) : falCspPlugin(process.env.DC_ALLOW_FAL === '1')],
  cacheDir: '../../.tmp/vite',
  // Local development reads the repository's `.env.local` (public `VITE_` names only reach the page). A production build does not: accounts are switched on in a
  // build only by passing VITE_CLERK_PUBLISHABLE_KEY to it on purpose.
  ...(command === 'serve' ? { envDir: '../..' } : {}),
  // Root-hosted: absolute asset URLs keep nested client routes (/aws/fixture) loading /assets/*, not /aws/assets/*.
  base: '/',
  // DC_MANIFEST=1 (check:bundle, own outDir only) emits the chunk graph; the deployed dist never contains it.
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', manifest: process.env.DC_MANIFEST === '1' },
  // Same-origin API in development: /api goes to the local platform server (`pnpm platform:dev`, 127.0.0.1:8787). Nothing calls it unless the person uses an account.
  server: { port: 5173, strictPort: false, proxy: { '/api': { target: process.env.PLATFORM_API_TARGET ?? 'http://127.0.0.1:8787', changeOrigin: false }, ...ai3dProxy } },
  preview: { proxy: ai3dProxy },
}));
