/* Optional Chromium check: the short-form controller overlay on routed fixture pages for Shorts, Reels, and TikTok. */
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve(import.meta.dirname, '..');
const unpacked = join(project, 'dist', 'unpacked');
const fixture = mkdtempSync(join(tmpdir(), 'media-catcher-reel-fixture-'));
const profile = mkdtempSync(join(tmpdir(), 'media-catcher-reel-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'media-catcher-reel-downloads-'));
for (const [name, size] of [['small.png', '400x400'], ['big.png', '1200x1200']]) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=orange:s=${size}`, '-frames:v', '1', join(fixture, name)]);
}

for (const [name, color] of [['a.webm', 'red'], ['b.webm', 'blue']]) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=240x426:r=30`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '12', '-c:v', 'libvpx-vp9', '-deadline', 'realtime',
    '-cpu-used', '8', '-c:a', 'libopus', '-shortest', '-f', 'webm', join(fixture, name)]);
}
// MSE rejects ffmpeg's muxed VP9+Opus (Opus pre-roll makes block timecodes go backwards), so the MSE page uses video only.
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=240x426:r=30', '-t', '12',
  '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-an', '-f', 'webm', join(fixture, 'mse.webm')]);
const media = name => readFileSync(join(fixture, name));

// Progressive <video> sources must answer Range requests or Chrome cannot seek them; fulfill ranges in the route.
const mediaOrigin = 'https://www.tiktok.com/media';
/** Fulfills a routed media request, honouring a single `bytes=` range like a real CDN. */
function fulfillMedia(route, name) {
  const data = media(name);
  const range = /^bytes=(d+)-(d*)$/.exec(route.request().headers().range || '');
  if (!range) return route.fulfill({ status: 200, contentType: 'video/webm', headers: { 'Accept-Ranges': 'bytes' }, body: data });
  const first = Number(range[1]);
  const last = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
  return route.fulfill({
    status: 206, contentType: 'video/webm', body: data.subarray(first, last + 1),
    headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${first}-${last}/${data.length}` }
  });
}

// Two full-height videos; the page forces mute on the second video's first play, like Instagram's autoplay.
const feedPage = (title, srcA, srcB) => `<!doctype html><title>${title}</title>
<style>body{margin:0;background:#000} video{display:block;width:400px;height:100vh;object-fit:cover;margin:0 auto} input{position:fixed;top:4px;left:4px}</style>
<input id="search" placeholder="search">
<video id="a" src="${srcA}" muted autoplay loop playsinline></video>
<video id="b" src="${srcB}" muted loop playsinline></video>
<script>
  const b = document.getElementById('b');
  b.addEventListener('play', () => { b.muted = true; }, { once: true });
  new IntersectionObserver(entries => entries.forEach(entry => entry.isIntersecting ? entry.target.play().catch(() => {}) : entry.target.pause()),
    { threshold: 0.6 }).observe(b);
</script>`;

const msePage = title => `<!doctype html><title>${title}</title><style>body{margin:0;background:#000} video{display:block;width:400px;height:100vh;margin:0 auto}</style>
<video id="a" muted autoplay playsinline></video>
<script>
  const video = document.getElementById('a');
  const source = new MediaSource();
  video.src = URL.createObjectURL(source);
  source.addEventListener('sourceopen', async () => {
    const buffer = source.addSourceBuffer('video/webm; codecs="vp9"');
    const data = new Uint8Array(await fetch('/media/mse.webm').then(response => response.arrayBuffer()));
    for (let offset = 0; offset < data.length; offset += 8000) {
      await new Promise(done => { buffer.addEventListener('updateend', done, { once: true }); buffer.appendBuffer(data.slice(offset, offset + 8000)); });
    }
    source.endOfStream();
    video.play().catch(() => {});
  }, { once: true });
</script>`;

// A carousel slide (overflow:hidden + transform) and an Instagram home-feed post whose permalink is a nearby link.
const carouselPage = `<!doctype html><title>Carousel fixture</title>
<style>body{margin:0;background:#000} .frame{width:400px;height:700px;margin:0 auto;overflow:hidden} .track{display:flex;transition:none}
.track > *{flex:none;width:400px;height:700px} img{background:#345}</style>
<div class="frame"><div class="track" id="track"><video id="a" src="/media/a.webm" muted autoplay loop playsinline></video><img alt=""></div></div>`;
// Home feed: another post above, then a post whose header holds profile, audio, and author-prefixed reel links, with the
// video nested 25 levels deep like Instagram's real markup.
const deepOpen = '<div>'.repeat(25);
const deepClose = '</div>'.repeat(25);
const feedMsePage = msePage('Instagram home feed')
  .replace('<video id="a"', '<a href="/explore/">Explore</a><article><a href="/other/p/otherpost/">1일</a><div style="height:10px"></div></article>' +
    '<article><header><a href="/zoe/">zoe</a> <a href="/reels/audio/998877/">오리지널 오디오</a> <a href="/zoe/reel/feedpost/">6주</a></header>' + deepOpen + '<video id="a"')
  .replace('</script>', '</script>' + deepClose + '</article>');

// An Instagram photo post: a transparent overlay covers the <img>, whose srcset offers a 1200 px original. The images are
// data: URLs because chrome.downloads bypasses Playwright routing and would otherwise reach the real site.
const dataPng = name => `data:image/png;base64,${readFileSync(join(fixture, name)).toString('base64')}`;
const photoPage = () => `<!doctype html><title>Instagram photo</title>
<style>body{margin:0;background:#fff} .post{position:relative;width:500px;height:500px;margin:60px auto} .post img{width:500px;height:500px;display:block}
.cover{position:absolute;inset:0}</style>
<div class="post"><img alt="" src="${dataPng('small.png')}" srcset="${dataPng('small.png')} 400w, ${dataPng('big.png')} 1200w" sizes="500px"><div class="cover"></div></div>`;

// YouTube-like layout: a 0 px tall <body> with overflow set and a fixed-position player (the real Shorts DOM).
const shortsLayoutPage = `<!doctype html><title>Shorts layout fixture</title>
<style>html,body{margin:0;height:0;overflow:hidden;background:#000} #shorts-container{position:fixed;inset:0;overflow:hidden}
#shorts-player{position:absolute;left:250px;top:30px;width:400px;height:700px;overflow:hidden} video{width:400px;height:700px}</style>
<div id="shorts-container"><div id="shorts-player"><video id="a" src="/media/a.webm" muted autoplay loop playsinline></video></div></div>`;

const pages = {
  'https://www.youtube.com/shorts/layout': shortsLayoutPage,
  'https://www.instagram.com/p/photo/': photoPage(),
  'https://www.instagram.com/p/carousel/': carouselPage,
  'https://www.instagram.com/': feedMsePage,
  'https://www.instagram.com/zoe/reel/feedpost/': msePage('Instagram post'),
  'https://www.instagram.com/stories/someone/3512345678901234567/': msePage('Instagram story'),
  // TikTok plays its visible video through an element styled with opacity 0.
  'https://www.tiktok.com/@hoardini/video/1': feedPage('TikTok fixture', `${mediaOrigin}/a.webm`, `${mediaOrigin}/b.webm`).replace('</style>', 'video{opacity:0}</style>'),
  'https://www.instagram.com/reel/abc/': msePage('Instagram fixture'),
  'https://www.youtube.com/shorts/test1': feedPage('Shorts fixture', '/media/a.webm', '/media/b.webm'),
  'https://www.youtube.com/watch?v=test1': feedPage('Watch fixture', '/media/a.webm', '/media/b.webm'),
  'https://www.facebook.com/reel/42': feedPage('Facebook fixture', '/media/a.webm', '/media/b.webm')
};

let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 900, height: 760 },
    acceptDownloads: true,
    downloadsPath: downloads,
    // Routing answers page requests before DNS; anything that bypasses it (downloads, extension fetches) must fail
    // instead of reaching the real sites.
    args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`, '--autoplay-policy=no-user-gesture-required',
      '--host-resolver-rules=MAP www.youtube.com ~NOTFOUND, MAP www.instagram.com ~NOTFOUND, MAP www.tiktok.com ~NOTFOUND, MAP www.facebook.com ~NOTFOUND']
  });
  await context.route(/^https:\/\/www\.(tiktok|instagram|youtube|facebook)\.com\//, route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/media/')) {
      fulfillMedia(route, url.pathname.slice(7));
      return;
    }
    const page = pages[url.href] || pages[`${url.origin}${url.pathname}`];
    if (page) route.fulfill({ status: 200, contentType: 'text/html', body: page });
    else route.fulfill({ status: 404, body: '' });
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  // The checks match Korean UI text; pin the language so an English test browser does not switch it.
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'ko' }));
  const page = await context.newPage();
  page.on('pageerror', error => console.error('page:', error.message));
  const bar = page.locator('[data-hoardini-reel] .bar');
  // The side panel may open and take the job immediately (a capture even reloads the tab), so accept either a queued
  // job or the panel's diagnostic record of a job started after the click.
  const waitForSavedJob = since => worker.evaluate(async since => {
    for (let attempt = 0; attempt < 80; attempt++) {
      const all = await chrome.storage.session.get(null);
      const queued = Object.entries(all).filter(([key]) => key.startsWith('job:window:')).flatMap(([, value]) => value)[0];
      if (queued) return queued;
      const diagnostic = (await chrome.storage.local.get('diagnostic:last'))['diagnostic:last'];
      if (diagnostic?.startedAt >= since && diagnostic.job) return { ...diagnostic.job, startedByPanel: true };
      await new Promise(done => setTimeout(done, 100));
    }
    return null;
  }, since);
  const videoState = id => page.evaluate(target => {
    const video = document.getElementById(target);
    return { paused: video.paused, time: video.currentTime, rate: video.playbackRate, muted: video.muted, duration: video.duration };
  }, id);

  // TikTok: overlay, shortcuts, persistence across videos, seek bar, and saving an http video.
  await page.goto('https://www.tiktok.com/@hoardini/video/1');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2);
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  const barBox = await bar.boundingBox();
  const videoBox = await page.locator('#a').boundingBox();
  if (barBox.y + barBox.height > videoBox.y + videoBox.height + 1 || barBox.x < videoBox.x - 1) throw new Error(`Overlay is not inside the active video: ${JSON.stringify({ barBox, videoBox })}`);
  const barLook = () => bar.evaluate(element => ({ opacity: getComputedStyle(element).opacity, pointer: getComputedStyle(element).pointerEvents }));
  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
  const idle = await barLook();
  if (idle.opacity !== '0' || idle.pointer !== 'none') throw new Error(`The bar must be invisible and click-through until the video is hovered: ${JSON.stringify(idle)}`);

  await page.mouse.move(videoBox.x + 100, videoBox.y + 100);
  await page.waitForTimeout(250);
  const hovered = await barLook();
  if (hovered.opacity !== '1' || hovered.pointer !== 'auto') throw new Error(`Hovering the video did not reveal the bar: ${JSON.stringify(hovered)}`);
  const before = await videoState('a');
  await page.keyboard.press('k');
  const toggled = await videoState('a');
  if (toggled.paused === before.paused) throw new Error('K did not toggle playback.');
  await page.keyboard.press('ArrowRight');
  const sought = await videoState('a');
  if (sought.time < toggled.time + 4) throw new Error(`ArrowRight did not seek forward: ${toggled.time} -> ${sought.time}`);
  await page.keyboard.press(']');
  await page.keyboard.press('m');
  const changed = await videoState('a');
  if (changed.rate !== 1.25 || changed.muted !== false) throw new Error(`Rate/mute shortcuts failed: ${JSON.stringify(changed)}`);
  await page.locator('#search').focus();
  await page.keyboard.press('k');
  if ((await videoState('a')).paused !== changed.paused) throw new Error('Shortcuts fired while typing in an input.');
  await page.locator('#search').blur();
  const stored = await worker.evaluate(() => chrome.storage.local.get('settings:reelPlayback'));
  if (stored['settings:reelPlayback']?.rate !== 1.25 || stored['settings:reelPlayback']?.muted !== false) throw new Error(`Playback settings were not saved: ${JSON.stringify(stored)}`);

  const seek = page.locator('[data-hoardini-reel] .seek');
  const seekBox = await seek.boundingBox();
  await page.mouse.click(seekBox.x + seekBox.width * 0.5, seekBox.y + seekBox.height / 2);
  const middle = await videoState('a');
  if (Math.abs(middle.time - middle.duration / 2) > 1.5) throw new Error(`Seek bar click did not seek near the middle: ${JSON.stringify(middle)}`);

  await page.evaluate(() => window.scrollTo(0, innerHeight));
  await page.waitForFunction(() => !document.getElementById('b').paused, null, { timeout: 10000 });
  await page.waitForTimeout(1200);
  const second = await videoState('b');
  if (second.rate !== 1.25 || second.muted !== false) throw new Error(`Settings did not carry over to the next video despite the site's forced mute: ${JSON.stringify(second)}`);
  const secondBox = await page.locator('#b').boundingBox();
  const movedBar = await bar.boundingBox();
  if (movedBar.y < secondBox.y || movedBar.y > secondBox.y + secondBox.height) throw new Error('Overlay did not move to the second video.');
  await page.mouse.move(secondBox.x + 100, secondBox.y + 100);

  let clickedAt = Date.now();
  await page.locator('[data-hoardini-reel] .save').click();
  const directJob = await waitForSavedJob(clickedAt);
  const directOk = directJob?.startedByPanel
    ? directJob.kind === 'direct' && directJob.host === 'www.tiktok.com'
    : directJob?.kind === 'direct' && directJob.url === `${mediaOrigin}/b.webm` && directJob.referrer === 'https://www.tiktok.com/@hoardini/video/1';
  if (!directOk) {
    throw new Error(`Save did not enqueue the current video as a direct job: ${JSON.stringify(directJob)}`);
  }
  await worker.evaluate(async () => {
    const all = await chrome.storage.session.get(null);
    await chrome.storage.session.remove(Object.keys(all).filter(key => key.startsWith('job:window:')));
  });

  // Instagram: an MSE (blob:) reel is saved as a playback-capture job.
  await page.goto('https://www.instagram.com/reel/abc/');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2 && document.getElementById('a').duration > 0, null, { timeout: 15000 });
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(800);
  await page.mouse.move(450, 200);
  clickedAt = Date.now();
  await page.locator('[data-hoardini-reel] .save').click();
  const captureJob = await waitForSavedJob(clickedAt);
  const captureOk = captureJob?.startedByPanel
    ? captureJob.kind === 'capture' && captureJob.host === 'www.instagram.com'
    : captureJob?.kind === 'capture' && captureJob.captureId && Math.abs(captureJob.expectedDuration - 12) < 0.5;
  if (!captureOk) {
    const toast = await page.locator('[data-hoardini-reel] .toast').textContent().catch(() => '');
    throw new Error(`Save did not enqueue a playback capture for the blob reel: ${JSON.stringify(captureJob)} (toast: ${toast})`);
  }

  // Carousel: sliding the video out of its overflow:hidden frame hides the bar even though the video stays in the viewport.
  await page.goto('https://www.instagram.com/p/carousel/');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2);
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  await page.evaluate(() => { document.getElementById('track').style.transform = 'translateX(-400px)'; });
  await bar.waitFor({ state: 'hidden', timeout: 3000 });

  // Home feed: saving a blob video offers its permalink, and the button opens that post.
  await page.goto('https://www.instagram.com/');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2 && document.getElementById('a').duration > 0, null, { timeout: 15000 });
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  await page.mouse.move(450, 200);
  await page.locator('[data-hoardini-reel] .save').click();
  const openPermalink = page.locator('[data-hoardini-reel] .toast button');
  await openPermalink.waitFor({ state: 'visible', timeout: 3000 });
  if ((await openPermalink.textContent()) !== '새 탭에서 영상 주소 열기') throw new Error('The feed toast did not offer to open the permalink.');
  const [permalinkTab] = await Promise.all([context.waitForEvent('page'), openPermalink.click()]);
  await permalinkTab.waitForURL('https://www.instagram.com/zoe/reel/feedpost/');
  if (page.url() !== 'https://www.instagram.com/') throw new Error(`The feed tab should stay on the feed: ${page.url()}`);
  await permalinkTab.close();

  // Switching the language updates the running overlay without a reload; switch back for the Korean checks below.
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'en' }));
  await page.waitForFunction(() => document.querySelector('[data-hoardini-reel]')?.shadowRoot.querySelector('.save')?.title.startsWith('Save'),
    null, { timeout: 3000 });
  await page.mouse.move(450, 200);
  await page.locator('[data-hoardini-reel] .save').click();
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-hoardini-reel]');
    return host?.shadowRoot.querySelector('.toast button')?.textContent === 'Open the video\'s page in a new tab';
  }, null, { timeout: 3000 });
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'ko' }));

  // Story item: the story URL is already the permalink, so Save queues the capture directly without a redirect offer.
  await page.goto('https://www.instagram.com/stories/someone/3512345678901234567/');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2 && document.getElementById('a').duration > 0, null, { timeout: 15000 });
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(800);
  await page.mouse.move(450, 200);
  clickedAt = Date.now();
  await page.locator('[data-hoardini-reel] .save').click();
  const storyJob = await waitForSavedJob(clickedAt);
  if (storyJob?.kind !== 'capture') throw new Error(`Saving a story did not queue a playback capture: ${JSON.stringify(storyJob)}`);

  // Photo post: hovering the image (under a transparent overlay) shows a save button that downloads the largest srcset source.
  await page.goto('https://www.instagram.com/p/photo/');
  await page.waitForFunction(() => document.querySelector('.post img').complete);
  const photoSave = page.locator('[data-hoardini-reel] .photo-save');
  await page.mouse.move(20, 20);
  await page.waitForTimeout(200);
  if (await photoSave.isVisible()) throw new Error('The photo save button is visible without hovering the photo.');
  const photoBox = await page.locator('.post img').boundingBox();
  await page.mouse.move(photoBox.x + photoBox.width / 2, photoBox.y + photoBox.height / 2);
  await photoSave.waitFor({ state: 'visible', timeout: 3000 });
  const photoClickedAt = Date.now();
  await photoSave.click();
  const toast = page.locator('[data-hoardini-reel] .toast');
  await page.waitForFunction(() => /사진을 저장했습니다|저장할 수 없습니다/.test(document.querySelector('[data-hoardini-reel]').shadowRoot.querySelector('.toast').textContent), null, { timeout: 15000 });
  const photoToast = await toast.textContent();
  if (!photoToast.includes('사진을 저장했습니다')) throw new Error(`Photo save failed: ${photoToast}`);
  const savedPhoto = await worker.evaluate(async since => (await chrome.downloads.search({ state: 'complete', orderBy: ['-startTime'] }))
    .find(item => new Date(item.startTime).getTime() >= since - 1000), photoClickedAt);
  if (savedPhoto?.url !== dataPng('big.png')) throw new Error(`The photo button did not download the largest srcset candidate: ${savedPhoto?.url?.slice(0, 60)}`);
  if (!readFileSync(savedPhoto.filename).equals(readFileSync(join(fixture, 'big.png')))) throw new Error('The saved photo bytes differ from the 1200 px source.');

  // Real YouTube layout: a zero-height <body> with overflow must not hide the bar.
  await page.goto('https://www.youtube.com/shorts/layout');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2);
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  await page.mouse.move(450, 300);
  await page.mouse.move(460, 310);
  await page.waitForTimeout(300);
  if ((await bar.evaluate(element => getComputedStyle(element).opacity)) !== '1') throw new Error('Hovering a Shorts-layout video did not reveal the bar.');
  const shortsBar = await bar.boundingBox();
  if (Math.abs(shortsBar.width - (400 - 16)) > 1) throw new Error(`The bar should span the video width minus 16 px: ${shortsBar.width}`);

  // YouTube Shorts and Facebook Reels show the overlay; a regular YouTube watch page does not.
  for (const url of ['https://www.youtube.com/shorts/test1', 'https://www.facebook.com/reel/42']) {
    await page.goto(url);
    await bar.waitFor({ state: 'visible', timeout: 10000 });
  }
  await page.goto('https://www.youtube.com/watch?v=test1');
  await page.waitForFunction(() => document.getElementById('a').readyState >= 2);
  await page.waitForTimeout(1500);
  if (await bar.isVisible().catch(() => false)) throw new Error('The overlay appeared on a regular YouTube watch page.');

  // Turning the site off through the popup's setting removes the overlay immediately.
  await page.goto('https://www.youtube.com/shorts/test1');
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:reelController': { youtube: false } }));
  await bar.waitFor({ state: 'hidden', timeout: 5000 });
  console.log('Reel controller: overlay placement, shortcuts, seek, persistence across videos, direct and capture saves, the photo save button, site rules, and the per-site toggle all work.');
} finally {
  if (context) await context.close();
  for (const path of [fixture, profile, downloads]) {
    if (!resolve(path).startsWith(resolve(tmpdir()) + '\\')) throw new Error(`Unsafe cleanup path: ${path}`);
    rmSync(path, { recursive: true, force: true });
  }
}
