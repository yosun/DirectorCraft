// Lets the platform server's TypeScript sources run with Node's built-in type stripping, with no tsx or esbuild
// dependency. Our sources import siblings without a file extension (the bundler-style tsconfig allows that); this hook
// maps `./x` to `./x.ts` or `./x/index.ts`. Used only by `pnpm platform:dev`.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[cm]?[jt]s$|\.json$/.test(specifier) && context.parentURL?.startsWith('file:')) {
      const base = new URL(specifier, context.parentURL);
      for (const candidate of [`${base.href}.ts`, `${base.href}/index.ts`]) {
        if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
