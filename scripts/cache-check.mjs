/* Optional Chrome check: a page-cached response remains usable after the server returns 410. */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve(import.meta.dirname, '..');
const unpacked = join(project, 'dist', 'unpacked');
const profile = mkdtempSync(join(tmpdir(), 'media-catcher-cache-'));
const data = Buffer.from('cached HLS segment fixture');
let hits = 0;
const server = createServer((request, response) => {
  if (request.url === '/segment.ts') {
    hits++;
    if (hits > 1) { response.writeHead(410).end(); return; }
    response.writeHead(200, { 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'video/mp2t' }).end(data);
  } else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Cache check</title>');
});
let context;
try {
  await new Promise(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
  const origin = `http://127.0.0.1:${server.address().port}`;
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  // The checks match Korean UI text; pin the language so an English test browser does not switch it.
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'ko' }));
  const page = await context.newPage();
  await page.goto(origin);
  const original = await page.evaluate(() => fetch('/segment.ts').then(response => response.text()));
  if (original !== data.toString() || hits !== 1) throw new Error('The fixture was not cached by the page.');
  const result = await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url: `${new URL(url).origin}/*` });
    if (!tab) throw new Error('Media tab not found.');
    return await new Promise((resolve, reject) => {
      const port = chrome.tabs.connect(tab.id, { name: 'MEDIA_PAGE_FETCH', frameId: 0 });
      const chunks = [];
      const timer = setTimeout(() => { port.disconnect(); reject(new Error('Page fetch timed out.')); }, 10000);
      port.onMessage.addListener(message => {
        if (message.type === 'CHUNK') {
          chunks.push(message.data);
          port.postMessage({ type: 'ACK', id: message.id });
        } else if (message.type === 'DONE') {
          clearTimeout(timer);
          port.disconnect();
          resolve(chunks.map(chunk => atob(chunk)).join(''));
        } else if (message.type === 'ERROR') {
          clearTimeout(timer);
          port.disconnect();
          reject(new Error('Page cache fetch failed.'));
        }
      });
      port.onDisconnect.addListener(() => {
        clearTimeout(timer);
        reject(new Error('Page content script disconnected.'));
      });
      port.postMessage({ type: 'FETCH', id: 1, url });
    });
  }, `${origin}/segment.ts`);
  if (result !== data.toString() || hits !== 1) throw new Error(`Cache was not reused; server requests: ${hits}`);
  console.log('Page cache reused a media response without a second server request.');
} finally {
  if (context) await context.close();
  await new Promise(resolveServer => server.close(resolveServer));
  if (!resolve(profile).startsWith(resolve(tmpdir()) + '\\')) throw new Error(`Unsafe cleanup path: ${profile}`);
  rmSync(profile, { recursive: true, force: true });
}
