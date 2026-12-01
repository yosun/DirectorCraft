import { fileURLToPath } from 'node:url';

/** Review screenshots go to the gitignored .tmp/screenshots unless SAVE_SCREENSHOTS=1, which refreshes the tracked docs/screenshots (D6). */
export const shotPath = (name: string): string =>
  fileURLToPath(new URL(process.env['SAVE_SCREENSHOTS'] === '1' ? `../docs/screenshots/${name}.png` : `../.tmp/screenshots/${name}.png`, import.meta.url));
