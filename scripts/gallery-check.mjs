/* Optional Chromium check: the unpacked extension finds page images, saves them individually and as a ZIP. */
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve(import.meta.dirname, '..');
const unpacked = join(project, 'dist', 'unpacked');
const fixture = mkdtempSync(join(tmpdir(), 'media-catcher-gallery-fixture-'));
const profile = mkdtempSync(join(tmpdir(), 'media-catcher-gallery-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'media-catcher-gallery-downloads-'));
const extracted = mkdtempSync(join(tmpdir(), 'media-catcher-gallery-zip-'));
const PAGE_TITLE = 'Gallery check page';

const images = {
  'plain.png': ['color=c=red:s=200x150', 'png'],
  'small.jpg': ['color=c=green:s=100x80', 'mjpeg'],
  'large.jpg': ['color=c=green:s=1200x900', 'mjpeg'],
  'lazy.jpg': ['color=c=blue:s=640x480', 'mjpeg'],
  'bg.png': ['color=c=yellow:s=300x200', 'png'],
  'pseudo.png': ['color=c=cyan:s=120x120', 'png'],
  'pic2x.png': ['color=c=magenta:s=800x600', 'png'],
  'pic1x.png': ['color=c=magenta:s=400x300', 'png'],
  'og.png': ['color=c=white:s=1200x630', 'png'],
  'linked.png': ['color=c=orange:s=500x500', 'png'],
  'protected.png': ['color=c=purple:s=256x256', 'png'],
  'pixel.gif': ['color=c=black:s=1x1', 'gif']
};
for (const [name, [source, codec]] of Object.entries(images)) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', source, '-frames:v', '1', '-c:v', codec, '-f', 'image2', join(fixture, name)]);
}
const hashOf = data => createHash('sha256').update(data).digest('hex');
const sourceHashes = Object.fromEntries(Object.keys(images).map(name => [name, hashOf(readFileSync(join(fixture, name)))]));

const pageHtml = `<!doctype html><html><head><title>${PAGE_TITLE}</title>
<meta property="og:image" content="/img/og.png">
<style>.bg{width:60px;height:60px;background-image:url('/img/bg.png')} .pseudo::before{content:url("/img/pseudo.png")}</style>
</head><body>
<img src="/img/plain.png" alt="plain">
<img src="/img/small.jpg" srcset="/img/small.jpg 100w, /img/large.jpg 1200w" sizes="100px">
<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="/img/lazy.jpg">
<div class="bg"></div><span class="pseudo"></span>
<picture><source srcset="/img/pic1x.png 1x, /img/pic2x.png 2x"><img src="/img/pic1x.png"></picture>
<svg width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" fill="tomato"/></svg>
<a href="/img/linked.png">linked image</a>
<img src="/img/protected.png">
<img src="/img/pixel.gif">
<a href="/audio/song.mp3">song</a>
</body></html>`;

let pageOrigin = '';
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path === '/gallery') { response.writeHead(200, { 'Content-Type': 'text/html' }).end(pageHtml); return; }
  if (path === '/audio/song.mp3') { response.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(Buffer.alloc(64)); return; }
  const name = path.startsWith('/img/') ? path.slice(5) : '';
  if (!images[name]) { response.writeHead(404).end(); return; }
  if (name === 'protected.png' && request.headers.referer !== `${pageOrigin}/gallery`) {
    response.writeHead(403, { 'Content-Type': 'text/plain' }).end('hotlink denied');
    return;
  }
  const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.gif') ? 'image/gif' : 'image/jpeg';
  response.writeHead(200, { 'Content-Type': type }).end(readFileSync(join(fixture, name)));
});

function listFiles(directory) {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

let context;
try {
  await new Promise(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
  pageOrigin = `http://127.0.0.1:${server.address().port}`;
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    downloadsPath: downloads,
    args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  // The checks match Korean UI text; pin the language so an English test browser does not switch it.
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'ko' }));
  const extensionId = new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto(`${pageOrigin}/gallery`);
  await page.waitForFunction(() => [...document.images].every(image => image.complete));
  const tabId = await worker.evaluate(async origin => (await chrome.tabs.query({ url: `${origin}/*` }))[0]?.id, pageOrigin);
  if (!Number.isInteger(tabId)) throw new Error('Gallery fixture tab not found.');

  const audio = await worker.evaluate(async id => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const items = (await chrome.storage.local.get(`media:${id}`))[`media:${id}`] || [];
      const song = items.find(item => item.url.endsWith('/audio/song.mp3'));
      if (song) return song;
      await new Promise(done => setTimeout(done, 100));
    }
    return null;
  }, tabId);
  if (audio?.kind !== 'audio') throw new Error(`Linked audio was not detected as audio: ${JSON.stringify(audio)}`);

  // Opening the gallery tab directly (no popup request) scans the window's active tab.
  const directPanel = await context.newPage();
  await directPanel.goto(`chrome-extension://${extensionId}/src/panel/panel.html`);
  await page.bringToFront();
  await directPanel.click('#tabGallery');
  await directPanel.waitForFunction(() => /이미지 \d+개를 찾았습니다/.test(document.getElementById('galleryStatus').textContent), null, { timeout: 30000 })
    .catch(async error => { throw new Error(`Gallery tab did not scan the active tab: ${await directPanel.$eval('#galleryStatus', element => element.textContent)} (${error.message})`); });
  await directPanel.close();

  const panel = await context.newPage();
  panel.on('pageerror', error => console.error('panel:', error.message));
  await panel.goto(`chrome-extension://${extensionId}/src/panel/panel.html`);
  await panel.evaluate(async ({ tabId, url, title }) => {
    const current = await chrome.windows.getCurrent();
    await chrome.storage.session.set({ [`gallery:window:${current.id}`]: { tabId, title, pageUrl: url, requestedAt: Date.now() } });
  }, { tabId, url: `${pageOrigin}/gallery`, title: PAGE_TITLE });
  await panel.waitForFunction(() => /이미지 \d+개를 찾았습니다/.test(document.getElementById('galleryStatus').textContent), null, { timeout: 30000 });
  // Thumbnails are lazy-loaded; scroll the grid so every thumbnail is requested before checking.
  await panel.evaluate(async () => {
    const grid = document.getElementById('galleryGrid');
    for (let top = 0; top <= grid.scrollHeight; top += 200) {
      grid.scrollTop = top;
      await new Promise(done => setTimeout(done, 50));
    }
  });
  // Hidden (display: none) lazy thumbnails never load by design, so wait only for visible cards.
  await panel.waitForFunction(() => [...document.querySelectorAll('.gallery-item:not(.hidden) img')].every(image => image.complete), null, { timeout: 30000 });
  await panel.waitForTimeout(300);

  const found = await panel.evaluate(() => [...document.querySelectorAll('.gallery-item')].map(card => ({ title: card.title, hidden: card.classList.contains('hidden') })));
  const expectations = {
    'plain.png': 'img', 'large.jpg': 'srcset best candidate', 'lazy.jpg': 'data-src', 'bg.png': 'CSS background',
    'pseudo.png': '::before content', 'pic2x.png': 'picture 2x', 'og.png': 'og:image', 'linked.png': 'image link',
    'protected.png': 'Referer-protected img', 'pixel.gif': 'tracking pixel'
  };
  for (const [name, label] of Object.entries(expectations)) {
    if (!found.some(item => item.title.endsWith(`/img/${name}`))) throw new Error(`Gallery missed ${label} (${name}): ${JSON.stringify(found)}`);
  }
  if (!found.some(item => /^inline-svg-\d+\.svg$/.test(item.title))) throw new Error('Gallery missed the inline SVG.');
  const pixel = found.find(item => item.title.endsWith('/img/pixel.gif'));
  if (!pixel.hidden) throw new Error('The 1x1 tracking pixel was not hidden by the default small-image filter.');

  // Save every visible image except the inline SVG and placeholders, compared by content hash below.
  await panel.click('#gallerySelectAll');
  await panel.click('#gallerySave');
  await panel.waitForFunction(() => /개 저장 완료|저장하지 못했습니다/.test(document.getElementById('galleryStatus').textContent), null, { timeout: 60000 });
  const saveStatus = await panel.$eval('#galleryStatus', element => element.textContent);
  const failedCards = async () => panel.$$eval('.gallery-item.failed', cards => cards.map(card => card.title));
  if (!/개 저장 완료/.test(saveStatus) || /실패/.test(saveStatus)) throw new Error(`Individual save failed: ${saveStatus} ${JSON.stringify(await failedCards())}`);

  const savedNames = await worker.evaluate(async () => (await chrome.downloads.search({ state: 'complete' })).map(item => item.filename));
  const savedHashes = new Set(savedNames.map(path => hashOf(readFileSync(path))));
  for (const name of ['plain.png', 'large.jpg', 'lazy.jpg', 'bg.png', 'pseudo.png', 'pic2x.png', 'og.png', 'linked.png', 'protected.png']) {
    if (!savedHashes.has(sourceHashes[name])) throw new Error(`Saved files do not contain an exact copy of ${name}.`);
  }

  await panel.click('#galleryZip');
  await panel.waitForFunction(() => /ZIP에 \d+개 저장 완료|저장하지 못했습니다/.test(document.getElementById('galleryStatus').textContent), null, { timeout: 60000 });
  const zipStatus = await panel.$eval('#galleryStatus', element => element.textContent);
  if (!/ZIP에 \d+개 저장 완료/.test(zipStatus) || /실패/.test(zipStatus)) throw new Error(`ZIP save failed: ${zipStatus}`);
  const zipPath = (await worker.evaluate(async () => (await chrome.downloads.search({ state: 'complete', orderBy: ['-startTime'] }))[0]?.filename));
  // Playwright stores downloads under GUID names without an extension; Expand-Archive requires `.zip`.
  const zipCopy = join(downloads, 'gallery-check.zip');
  copyFileSync(zipPath, zipCopy);
  execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipCopy}' -DestinationPath '${extracted}' -Force`]);
  const zipFiles = listFiles(extracted);
  const zipHashes = new Set(zipFiles.map(path => hashOf(readFileSync(path))));
  for (const name of ['plain.png', 'large.jpg', 'protected.png', 'og.png']) {
    if (!zipHashes.has(sourceHashes[name])) throw new Error(`ZIP does not contain an exact copy of ${name}.`);
  }
  if (!zipFiles.some(path => path.endsWith('.svg'))) throw new Error('ZIP is missing the inline SVG.');

  const rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  if (rules.length) throw new Error(`Referer rules were not removed: ${JSON.stringify(rules)}`);
  const leftovers = await panel.evaluate(async () => {
    const names = [];
    for await (const [name] of (await navigator.storage.getDirectory()).entries()) if (name.startsWith('media-catcher-')) names.push(name);
    return names;
  });
  if (leftovers.length) throw new Error(`Temporary OPFS directories remain: ${leftovers.join(', ')}`);
  console.log(`Gallery found ${found.length} images; ${saveStatus.split(' · ')[0]} individually and ${zipFiles.length} files in the ZIP match the sources; linked audio detected.`);
} finally {
  if (context) await context.close();
  await new Promise(resolveServer => server.close(resolveServer));
  for (const path of [fixture, profile, downloads, extracted]) {
    if (!resolve(path).startsWith(resolve(tmpdir()) + '\\')) throw new Error(`Unsafe cleanup path: ${path}`);
    rmSync(path, { recursive: true, force: true });
  }
}
