const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup() {
  const stored = {};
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
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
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
  const context = vm.createContext({ chrome, URL, crypto, Date, console });
  context.importScripts = file => vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8'), context);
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
