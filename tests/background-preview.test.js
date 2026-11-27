import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const backgroundScript = fs.readFileSync(new URL('../generated/background.js', import.meta.url), 'utf8');

function setup({ uiLanguage = 'ko-KR', language } = {}) {
  const stored = language ? { 'settings:language': language } : {};
  const sessionStored = {};
  const listeners = {};
  const chrome = {
    storage: {
      local: {
        get: async key => key === null ? { ...stored } : { [key]: stored[key] },
        set: async entries => Object.assign(stored, entries),
        remove: async key => { delete stored[key]; }
      },
      session: {
        get: async key => ({ [key]: sessionStored[key] }),
        set: async entries => Object.assign(sessionStored, entries),
        remove: async key => { delete sessionStored[key]; }
      }
    },
    i18n: { getUILanguage: () => uiLanguage },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    sidePanel: { open: async options => { listeners.panelOpens = (listeners.panelOpens || 0) + 1; listeners.lastPanel = options; } },
    downloads: {
      download: async options => { listeners.downloads = [...(listeners.downloads || []), options]; return 77; },
      search: async () => [{ id: 77, state: listeners.downloadState || 'complete', error: listeners.downloadError }],
      onChanged: { addListener: () => {}, removeListener: () => {} }
    },
    runtime: {
      sendMessage: async () => {},
      onMessage: { addListener: callback => { listeners.message = callback; } }
    },
    webRequest: { onHeadersReceived: { addListener: callback => { listeners.headers = callback; } } },
    tabs: {
      get: async () => ({ title: 'Page title' }),
      sendMessage: async () => ({ ok: true }),
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: () => {} }
    }
  };
  const context = vm.createContext({ chrome, URL, crypto, Date, console, setTimeout, clearTimeout });
  vm.runInContext(backgroundScript, context);
  return { stored, sessionStored, listeners };
}

async function until(check) {
  for (let i = 0; i < 50; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for stored media');
}

test('attaches a playback frame to a nearby HLS playlist', async () => {
  const { stored, listeners } = setup();
  listeners.headers({
    tabId: 7, method: 'GET', statusCode: 200,
    url: 'https://example.com/main.m3u8',
    responseHeaders: [{ name: 'content-type', value: 'application/vnd.apple.mpegurl' }]
  });
  await until(() => stored['media:7']?.length === 1);
  const image = 'data:image/jpeg;base64,YWJj';
  listeners.message({
    type: 'VIDEO_PREVIEW', preview: {
      image, sourceUrl: 'blob:https://example.com/video', playbackId: 'main',
      playing: true, visibleArea: 20000, capturedAt: Date.now(), width: 1280, height: 720, duration: 123
    }
  }, { tab: { id: 7 } }, () => {});
  await until(() => stored['media:7'][0].thumbnail === image);
  assert.equal(stored['media:7'][0].height, 720);
  assert.equal(stored['media:7'][0].duration, 123);
});

test('keeps a direct video poster with its matching file', async () => {
  const { stored, listeners } = setup();
  listeners.message({ type: 'PAGE_MEDIA', items: [{
    url: 'https://example.com/clip.mp4', poster: 'https://example.com/clip.jpg'
  }] }, { tab: { id: 8, title: 'Page title', url: 'https://example.com/watch' } }, () => {});
  await until(() => stored['media:8']?.length === 1);
  assert.equal(stored['media:8'][0].thumbnail, 'https://example.com/clip.jpg');
});

test('matches media inside a selected iframe', async () => {
  const { stored, sessionStored, listeners } = setup();
  listeners.message({ type: 'PAGE_MEDIA', items: [{
    url: 'https://example.com/main.mp4', playbackId: 'main-player'
  }] }, {
    tab: { id: 9, title: 'Page title', url: 'https://example.com/watch' },
    frameId: 3,
    url: 'https://example.com/player?id=1'
  }, () => {});
  await until(() => stored['media:9']?.length === 1);
  const response = await new Promise(resolve => listeners.message({
    type: 'AREA_MEDIA_SELECTED',
    selection: { sourceUrls: [], playbackIds: [], frameUrls: ['https://example.com/player?id=1'], mediaCount: 0 }
  }, { tab: { id: 9 }, frameId: 0 }, resolve));
  assert.equal(response.ok, true);
  assert.equal(response.matched, 1);
  assert.equal(sessionStored['selection:9'].matchedIds.length, 1);
  assert.equal(sessionStored['selection:9'].matchedIds[0], stored['media:9'][0].id);
  assert.equal(sessionStored['selection:9'].frameId, 0);
  assert.equal(sessionStored['selection:9'].frameUrls[0], 'https://example.com/player?id=1');
});

test('background queues downloads from multiple tabs in the same window', async () => {
  const { sessionStored, listeners } = setup();
  const job = { kind: 'direct', url: 'https://example.com/video.mp4', title: 'Video', format: 'MP4' };
  const firstResponse = await new Promise(resolve => listeners.message({
    type: 'ENQUEUE_DOWNLOAD', tabId: 10, windowId: 4, job
  }, {}, resolve));
  const secondJob = { ...job, url: 'https://example.com/other.mp4', title: 'Other tab' };
  const secondResponse = await new Promise(resolve => listeners.message({
    type: 'ENQUEUE_DOWNLOAD', tabId: 11, windowId: 4, job: secondJob
  }, {}, resolve));
  assert.equal(firstResponse.ok, true);
  assert.equal(secondResponse.queued, 2);
  assert.equal(JSON.stringify(sessionStored['job:window:4']), JSON.stringify([
    { ...job, tabId: 10 },
    { ...secondJob, tabId: 11 }
  ]));
});

test('keeps HLS manifests when many direct media requests arrive later', async () => {
  const { stored, listeners } = setup();
  listeners.headers({
    tabId: 11, method: 'GET', statusCode: 200,
    url: 'https://manifest.example/id/video/audio.m3u8',
    responseHeaders: [{ name: 'content-type', value: 'application/vnd.apple.mpegurl' }]
  });
  for (let index = 0; index < 75; index++) {
    listeners.headers({
      tabId: 11, method: 'GET', statusCode: 200,
      url: `https://media.example/sound-${index}.mp3`,
      responseHeaders: [{ name: 'content-type', value: 'audio/mpeg' }]
    });
  }
  await until(() => stored['media:11']?.length === 61);
  assert.equal(stored['media:11'].filter(item => item.kind === 'stream').length, 1);
  assert.equal(stored['media:11'].filter(item => item.kind !== 'stream').length, 60);
  assert.equal(stored['media:11'].some(item => item.url.endsWith('/audio.m3u8')), true);
});

test('marks only the CHZZK clip whose segments are actually playing', async () => {
  const { stored, listeners } = setup();
  const mainBase = 'https://b02-kr-smp-vod.pstatic.net/glive-clip/c/read/v2/VOD_ALPHA/main-clip/hls/';
  const recommendedBase = 'https://b02-kr-smp-vod.pstatic.net/glive-clip/c/read/v2/VOD_ALPHA/recommended-clip/hls/';
  for (const url of [`${mainBase}master.m3u8`, `${recommendedBase}master.m3u8`]) {
    listeners.headers({
      tabId: 12, method: 'GET', statusCode: 200, url,
      responseHeaders: [{ name: 'content-type', value: 'application/vnd.apple.mpegurl' }]
    });
  }
  await until(() => stored['media:12']?.length === 2);
  listeners.headers({
    tabId: 12, method: 'GET', statusCode: 200, url: `${mainBase}main-000001.ts`,
    responseHeaders: [{ name: 'content-type', value: 'video/mp2t' }]
  });
  await until(() => stored['media:12'].some(item => item.playbackActive));
  assert.equal(stored['media:12'].find(item => item.url.includes('/main-clip/')).playbackActive, true);
  assert.equal(stored['media:12'].find(item => item.url.includes('/recommended-clip/')).playbackActive, false);
});

test('stores one playback-capture card per frame and keeps the longer main session', async () => {
  const { stored, listeners } = setup();
  const sender = { tab: { id: 13, title: 'YouTube video', url: 'https://www.youtube.com/watch?v=abc' }, frameId: 0, url: 'https://www.youtube.com/watch?v=abc' };
  listeners.message({ type: 'MSE_MEDIA', item: { captureId: '2', duration: 1123, width: 1920, height: 1080 } }, sender, () => {});
  await until(() => stored['media:13']?.length === 1);
  listeners.message({ type: 'MSE_MEDIA', item: { captureId: '3', duration: 15 } }, sender, () => {});
  listeners.message({ type: 'MSE_MEDIA', item: { captureId: '2', duration: 1123, width: 2560, height: 1440 } }, sender, () => {});
  await until(() => stored['media:13'][0].height === 1440);
  const [item] = stored['media:13'];
  assert.equal(stored['media:13'].length, 1);
  assert.equal(item.kind, 'capture');
  assert.equal(item.captureId, '2');
  assert.equal(item.duration, 1123);
  assert.equal(item.url, 'https://www.youtube.com/watch?v=abc');
  assert.equal(item.downloadable, false);
});

test('background accepts playback-capture jobs', async () => {
  const { sessionStored, listeners } = setup();
  const job = { kind: 'capture', url: 'https://www.youtube.com/watch?v=abc', title: 'Video', format: '녹화', expectedDuration: 1123 };
  const response = await new Promise(resolve => listeners.message({ type: 'ENQUEUE_DOWNLOAD', tabId: 14, windowId: 5, job }, {}, resolve));
  assert.equal(response.ok, true);
  assert.equal(sessionStored['job:window:5'][0].kind, 'capture');
});

test('background records an image gallery request for the window', async () => {
  const { sessionStored, listeners } = setup();
  const response = await new Promise(resolve => listeners.message({
    type: 'OPEN_IMAGE_GALLERY', tabId: 21, windowId: 6, title: 'Photos', pageUrl: 'https://example.com/photos'
  }, {}, resolve));
  assert.equal(response.ok, true);
  const request = sessionStored['gallery:window:6'];
  assert.equal(request.tabId, 21);
  assert.equal(request.pageUrl, 'https://example.com/photos');
  assert.ok(request.requestedAt > 0);
  const rejected = await new Promise(resolve => listeners.message({ type: 'OPEN_IMAGE_GALLERY', tabId: 21, windowId: 6, pageUrl: 'chrome://settings' }, {}, resolve));
  assert.equal(rejected.ok, false);
});

test('audio-only playback capture cards keep the audioOnly flag', async () => {
  const { stored, listeners } = setup();
  const sender = { tab: { id: 22, title: 'Music', url: 'https://music.example/track' }, frameId: 0, url: 'https://music.example/track' };
  listeners.message({ type: 'MSE_MEDIA', item: { captureId: '1', duration: 200, audioOnly: true } }, sender, () => {});
  await until(() => stored['media:22']?.length === 1);
  assert.equal(stored['media:22'][0].audioOnly, true);
});

test('reel save enqueues a direct job for an http video and opens the window panel', async () => {
  const { sessionStored, listeners } = setup();
  const sender = { tab: { id: 31, windowId: 9, title: 'Clip', url: 'https://www.tiktok.com/@u/video/1' }, frameId: 0, url: 'https://www.tiktok.com/@u/video/1' };
  const response = await new Promise(resolve => listeners.message({
    type: 'REEL_SAVE', src: 'https://v16.tiktokcdn.example/video/tos/abc', title: 'Clip', duration: 15
  }, sender, resolve));
  assert.equal(response.ok, true);
  assert.equal(response.kind, 'direct');
  assert.equal(response.panelOpened, true);
  assert.equal(listeners.lastPanel.windowId, 9);
  const [job] = sessionStored['job:window:9'];
  assert.equal(job.kind, 'direct');
  assert.equal(job.tabId, 31);
  assert.equal(job.referrer, 'https://www.tiktok.com/@u/video/1');
  assert.equal(job.format, 'MP4');
});

test('reel save enqueues a playback capture for a blob video with session details', async () => {
  const { sessionStored, listeners } = setup();
  const sender = { tab: { id: 32, windowId: 10, title: 'Reel', url: 'https://www.instagram.com/reel/abc/' }, frameId: 0, url: 'https://www.instagram.com/reel/abc/' };
  const response = await new Promise(resolve => listeners.message({
    type: 'REEL_SAVE', src: 'blob:https://www.instagram.com/1', title: 'Reel', capture: { captureId: '4', duration: 21.5 }
  }, sender, resolve));
  assert.equal(response.ok, true);
  const [job] = sessionStored['job:window:10'];
  assert.equal(job.kind, 'capture');
  assert.equal(job.url, 'https://www.instagram.com/reel/abc/');
  assert.equal(job.captureId, '4');
  assert.equal(job.expectedDuration, 21.5);
});

test('reel save rejects a blob video without a known capture session', async () => {
  const { sessionStored, listeners } = setup();
  const sender = { tab: { id: 33, windowId: 11, url: 'https://www.instagram.com/reel/x/' }, frameId: 0, url: 'https://www.instagram.com/reel/x/' };
  const response = await new Promise(resolve => listeners.message({ type: 'REEL_SAVE', src: 'blob:https://www.instagram.com/2' }, sender, resolve));
  assert.equal(response.ok, false);
  assert.match(response.error, /재생 정보를 찾지 못했습니다/);
  assert.equal(sessionStored['job:window:11'], undefined);
});

test('image save downloads the photo under Hoardini/<title>/ and reports completion', async () => {
  const { listeners } = setup();
  const sender = { tab: { id: 41, windowId: 3, title: 'zoe on Instagram' }, frameId: 0, url: 'https://www.instagram.com/p/abc/' };
  const response = await new Promise(resolve => listeners.message({
    type: 'IMAGE_SAVE', url: 'https://scontent.cdninstagram.com/v/t51/photo_n.jpg?stp=dst', name: 'photo_n.jpg', title: 'zoe: "hi" | Instagram'
  }, sender, resolve));
  assert.equal(response.ok, true);
  assert.equal(listeners.downloads[0].filename, 'Hoardini/zoe hi Instagram/photo_n.jpg');
  assert.equal(listeners.downloads[0].conflictAction, 'uniquify');
});

test('image save reports a server refusal and rejects non-image URLs', async () => {
  const { listeners } = setup();
  listeners.downloadState = 'interrupted';
  listeners.downloadError = 'SERVER_FORBIDDEN';
  const sender = { tab: { id: 42, title: 'Page' }, frameId: 0, url: 'https://www.instagram.com/p/x/' };
  const refused = await new Promise(resolve => listeners.message({ type: 'IMAGE_SAVE', url: 'https://cdn.example/a.jpg', name: 'a.jpg' }, sender, resolve));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /403/);
  const invalid = await new Promise(resolve => listeners.message({ type: 'IMAGE_SAVE', url: 'javascript:alert(1)', name: 'x' }, sender, resolve));
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /이미지 주소/);
});

test('background errors follow the saved language setting', async () => {
  const { listeners } = setup({ uiLanguage: 'ko-KR', language: 'en' });
  await new Promise(resolve => setTimeout(resolve, 0));
  const sender = { tab: { id: 43, title: 'Page' }, frameId: 0, url: 'https://www.instagram.com/p/x/' };
  const invalid = await new Promise(resolve => listeners.message({ type: 'IMAGE_SAVE', url: 'javascript:alert(1)', name: 'x' }, sender, resolve));
  assert.equal(invalid.error, 'This image URL cannot be saved.');
});

test('background errors follow an English browser when the setting is auto', async () => {
  const { listeners } = setup({ uiLanguage: 'en-US' });
  await new Promise(resolve => setTimeout(resolve, 0));
  const sender = { tab: { id: 44, windowId: 12, url: 'https://www.instagram.com/reel/x/' }, frameId: 0, url: 'https://www.instagram.com/reel/x/' };
  const response = await new Promise(resolve => listeners.message({ type: 'REEL_SAVE', src: 'blob:https://www.instagram.com/3' }, sender, resolve));
  assert.match(response.error, /No playback information found/);
});
