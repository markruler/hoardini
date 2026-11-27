/* Optional Chrome check: the extension loads from both the project root and dist/unpacked with every asset present. */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve(import.meta.dirname, '..');
const targets = [['project root', project], ['dist/unpacked', join(project, 'dist', 'unpacked')]];
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Load check</title><video src="/clip.mp4"></video>');
});

/** Loads one extension directory and verifies the worker, both pages, and the content script. */
async function checkTarget(label, extensionPath, origin) {
  const profile = mkdtempSync(join(tmpdir(), 'hoardini-load-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'ko' }));
    const missing = await worker.evaluate(async () => {
      const manifest = chrome.runtime.getManifest();
      const paths = [
        manifest.background.service_worker,
        manifest.action.default_popup,
        manifest.side_panel.default_path,
        ...manifest.content_scripts.flatMap(entry => entry.js),
        'generated/panel.js', 'generated/popup.js', 'generated/image-scan.js',
        'generated/ffmpeg-worker.js', 'generated/ffmpeg-core.js', 'generated/ffmpeg-core.wasm',
      ];
      const results = await Promise.all(paths.map(async path => (await fetch(chrome.runtime.getURL(path)).catch(() => null))?.ok ? null : path));
      return results.filter(Boolean);
    });
    if (missing.length) throw new Error(`${label}: missing ${missing.join(', ')}`);

    const errors = [];
    const panel = await context.newPage();
    panel.on('pageerror', error => errors.push(`panel: ${error.message}`));
    await panel.goto(`chrome-extension://${extensionId}/src/panel/panel.html`);
    await panel.waitForFunction(() => document.getElementById('phase')?.textContent === '대기 중');
    // Choosing English in the panel picker re-renders the idle panel live.
    await panel.selectOption('#languageSelect', 'en');
    await panel.waitForFunction(() => document.getElementById('phase')?.textContent === 'Idle' && document.documentElement.lang === 'en');
    await panel.selectOption('#languageSelect', 'ko');
    await panel.waitForFunction(() => document.getElementById('phase')?.textContent === '대기 중');
    const popup = await context.newPage();
    popup.on('pageerror', error => errors.push(`popup: ${error.message}`));
    await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
    await popup.waitForFunction(() => document.getElementById('pageTitle')?.textContent.trim().length > 0);

    const page = await context.newPage();
    await page.goto(`${origin}/`);
    const scanned = await worker.evaluate(async url => {
      for (let attempt = 0; attempt < 50; attempt++) {
        const [tab] = await chrome.tabs.query({ url: `${url}/*` });
        const items = tab ? (await chrome.storage.local.get(`media:${tab.id}`))[`media:${tab.id}`] : null;
        if (items?.some(item => item.url.endsWith('/clip.mp4'))) return true;
        await new Promise(done => setTimeout(done, 100));
      }
      return false;
    }, origin);
    if (!scanned) throw new Error(`${label}: the content script did not report the page video.`);
    if (errors.length) throw new Error(`${label}: ${errors.join('; ')}`);
    console.log(`${label}: worker, popup, side panel (ko/en switch), and content script load (${extensionId}).`);
  } finally {
    await context?.close();
    if (!resolve(profile).startsWith(resolve(tmpdir()) + '\\')) throw new Error(`Unsafe cleanup path: ${profile}`);
    rmSync(profile, { recursive: true, force: true });
  }
}

try {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const [label, path] of targets) await checkTarget(label, path, origin);
} finally {
  server.close();
}
