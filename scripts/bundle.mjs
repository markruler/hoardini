/* Bundles every extension entry point from src/ into generated/ and copies the local FFmpeg core next to them. */
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'generated');

// Content scripts, the service worker, and the popup are classic scripts, so they are wrapped as IIFEs. The side
// panel and the FFmpeg worker stay ES modules because the FFmpeg client resolves the worker with import.meta.url.
const ENTRIES = [
  { input: 'src/background/index.js', output: 'background.js', format: 'iife' },
  { input: 'src/content/index.js', output: 'content.js', format: 'iife' },
  { input: 'src/content/mse-hook.js', output: 'mse-hook.js', format: 'iife' },
  { input: 'src/content/image-scan-entry.js', output: 'image-scan.js', format: 'iife' },
  { input: 'src/reel/index.js', output: 'reel.js', format: 'iife' },
  { input: 'src/popup/index.js', output: 'popup.js', format: 'iife' },
  { input: 'src/panel/index.js', output: 'panel.js', format: 'esm' },
  { input: 'src/ffmpeg/worker.js', output: 'ffmpeg-worker.js', format: 'esm' },
];
const FFMPEG_CORE_FILES = ['ffmpeg-core.js', 'ffmpeg-core.wasm'];

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
await Promise.all(ENTRIES.map(entry => build({
  entryPoints: [join(root, entry.input)],
  outfile: join(outdir, entry.output),
  bundle: true,
  format: entry.format,
  platform: 'browser',
  target: 'chrome111',
  charset: 'utf8',
  legalComments: 'inline',
  logLevel: 'warning',
})));
for (const file of FFMPEG_CORE_FILES) {
  copyFileSync(join(root, 'node_modules', '@ffmpeg', 'core', 'dist', 'esm', file), join(outdir, file));
}
console.log(`Bundled ${ENTRIES.length} entry points into generated/`);
