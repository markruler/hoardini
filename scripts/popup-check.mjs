/* Optional browser layout check for long media titles. */
import { chromium } from 'playwright-core';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 394, height: 600 } });
  await page.addInitScript(() => {
    const title = 'A very long media title '.repeat(30);
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 45;
    const context = canvas.getContext('2d');
    context.fillStyle = '#845edb';
    context.fillRect(0, 0, 80, 45);
    const thumbnail = canvas.toDataURL('image/jpeg');
    const mediaItems = Array.from({ length: 13 }, (_, index) => ({
      id: `item-${index}`,
      url: `https://example.com/${'long-file-name'.repeat(30)}-${index}.m3u8`,
      kind: index % 4 ? 'video' : 'stream',
      format: index % 4 ? 'MP4' : 'HLS',
      downloadable: index % 4 !== 0,
      title,
      size: 121000 + index,
      thumbnail
    }));
    mediaItems.push(
      { id: 'group-a', url: 'https://manifest.example/id/shared-video/itag/234/index.m3u8', kind: 'stream', format: 'HLS', downloadable: false, title, thumbnail },
      { id: 'group-b', url: 'https://manifest.example/id/shared-video/itag/270/index.m3u8', kind: 'stream', format: 'HLS', downloadable: false, title, thumbnail },
      { id: 'chzzk-main', url: 'https://b02-kr-smp-vod.pstatic.net/glive-clip/c/read/v2/VOD_ALPHA/main-clip/hls/main.m3u8', kind: 'stream', format: 'HLS', downloadable: false, title, thumbnail, playbackActive: true, primaryMedia: true },
      { id: 'capture-main', url: 'https://chzzk.naver.com/clips/main', kind: 'capture', format: 'MSE', downloadable: false, title, thumbnail, duration: 1123, height: 1440, frameId: 0, captureId: '2' },
      { id: 'capture-audio', url: 'https://chzzk.naver.com/clips/main#audio', kind: 'capture', format: 'MSE', downloadable: false, title, duration: 200, frameId: 1, captureId: '3', audioOnly: true },
      { id: 'chzzk-recommended', url: 'https://b02-kr-smp-vod.pstatic.net/glive-clip/c/read/v2/VOD_ALPHA/recommended-clip/hls/recommended.m3u8', kind: 'stream', format: 'HLS', downloadable: false, title, thumbnail, playbackActive: false }
    );
    let rescanAttempts = 0;
    window.__scannerInjections = 0;
    window.__queuedJobs = 0;
    const localStored = {};
    const localListeners = new Set();
    window.chrome = {
      i18n: { getUILanguage: () => 'ko-KR' },
      tabs: {
        query: async () => [{ id: 1, windowId: 7, title, url: 'https://chzzk.naver.com/clips/main' }],
        sendMessage: async (_tabId, message) => {
          if (message.type === 'RESCAN_MEDIA' && rescanAttempts++ === 0) throw new Error('Could not establish connection. Receiving end does not exist.');
          return { ok: true };
        }
      },
      scripting: { executeScript: async () => { window.__scannerInjections++; } },
      storage: {
        onChanged: { addListener: listener => localListeners.add(listener) },
        local: {
          set: async value => {
            const changes = Object.fromEntries(Object.entries(value).map(([key, newValue]) => [key, { oldValue: localStored[key], newValue }]));
            Object.assign(localStored, value);
            localListeners.forEach(listener => listener(changes, 'local'));
          },
          get: async () => ({ ...localStored, 'media:1': mediaItems, 'diagnostic:last': {
          version: '1.18.0', status: 'running', phase: '파일 합치는 중', detail: '영상과 음성을 하나의 파일로 만들고 있습니다.',
          startedAt: Date.now() - 30000, updatedAt: Date.now() - 20000,
          job: { kind: 'stream', format: 'HLS', host: 'example.com' },
          memory: { usedBytes: 500000000, totalBytes: 600000000, limitBytes: 1000000000 }
        } })
        },
        session: {
          get: async () => ({}),
          set: async value => { window.__queuedJobs += value['job:window:7']?.length || 0; },
          remove: async () => {}
        }
      },
      sidePanel: { open: options => { window.__sidePanelTarget = options; return new Promise(() => {}); } },
      runtime: {
        sendMessage: async message => {
          if (message.type === 'OPEN_IMAGE_GALLERY') { window.__galleryRequest = message; return { ok: true }; }
          if (message.type === 'ENQUEUE_DOWNLOAD') { window.__queuedJobs++; window.__lastJob = message.job; window.__lastWindowId = message.windowId; return { ok: true, queued: 1 }; }
        },
        onMessage: { addListener: () => {} }
      }
    };
  });
  await page.goto(pathToFileURL(resolve(import.meta.dirname, '../src/popup/popup.html')).href);
  await page.waitForSelector('.media-card');
  await page.waitForSelector('.media-thumb.has-image');
  await page.waitForSelector('.diagnostic-panel.visible');
  const bounds = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    viewport: innerWidth,
    buttonRight: document.querySelector('.media-action').getBoundingClientRect().right,
    cardRight: document.querySelector('.media-card').getBoundingClientRect().right,
    diagnosticText: document.getElementById('diagnosticSummary').textContent,
    diagnosticState: document.getElementById('diagnosticState').textContent,
    diagnosticOpen: document.getElementById('diagnosticPanel').open,
    diagnosticHeight: document.getElementById('diagnosticPanel').getBoundingClientRect().height,
    topbarHeight: document.querySelector('.topbar').getBoundingClientRect().height,
    pageCardHeight: document.querySelector('.page-card').getBoundingClientRect().height
  }));
  if (bounds.scrollWidth > bounds.viewport || bounds.buttonRight > bounds.cardRight) throw new Error(JSON.stringify(bounds));
  if (!bounds.diagnosticText.includes('비정상 종료') || bounds.diagnosticState !== '비정상 종료' || bounds.diagnosticOpen ||
      bounds.diagnosticHeight > 36 || bounds.topbarHeight > 62 || bounds.pageCardHeight > 50) throw new Error(JSON.stringify(bounds));
  await page.click('#diagnosticPanel summary');
  const expandedDiagnostic = await page.evaluate(() => ({
    open: document.getElementById('diagnosticPanel').open,
    height: document.getElementById('diagnosticPanel').getBoundingClientRect().height
  }));
  if (!expandedDiagnostic.open || expandedDiagnostic.height <= bounds.diagnosticHeight + 30) throw new Error(JSON.stringify(expandedDiagnostic));
  await page.click('#diagnosticPanel summary');
  await page.click('#reloadButton');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('다시 확인했습니다'));
  const recovery = await page.evaluate(() => ({ injections: window.__scannerInjections, status: document.getElementById('status').textContent }));
  if (recovery.injections !== 1) throw new Error(JSON.stringify(recovery));
  const scrolling = await page.evaluate(() => {
    const root = document.scrollingElement;
    const list = document.getElementById('mediaList');
    const card = list.querySelector('.media-card');
    return {
      rootClientHeight: root.clientHeight,
      rootScrollHeight: root.scrollHeight,
      listClientHeight: list.clientHeight,
      listScrollHeight: list.scrollHeight,
      cardHeight: card?.getBoundingClientRect().height || 0
    };
  });
  if (scrolling.rootScrollHeight > scrolling.rootClientHeight || scrolling.listScrollHeight <= scrolling.listClientHeight ||
      scrolling.listClientHeight < 130 || scrolling.cardHeight < 78) {
    throw new Error(JSON.stringify(scrolling));
  }
  const groupedCard = page.locator('.media-card').filter({ hasText: '자동 선택 · 후보 2개' });
  if (await groupedCard.count() !== 1) throw new Error('Matching HLS variants were not grouped into one card.');
  if (await page.locator('.media-title[title*="/main-clip/"]').count() !== 1 ||
      await page.locator('.media-title[title*="/recommended-clip/"]').count() !== 0 ||
      !await page.locator('.media-title[title*="/main-clip/"] + .media-meta').textContent().then(text => text.includes('메인 클립'))) {
    throw new Error('The playing CHZZK clip was not isolated from recommendations.');
  }
  await groupedCard.locator('.media-action').click();
  await page.waitForFunction(() => window.__queuedJobs === 1);
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Chrome 사이드 패널에 전달'));
  const completedPanel = await page.evaluate(() => ({
    queuedJobs: window.__queuedJobs,
    status: document.getElementById('status').textContent,
    candidateCount: window.__lastJob?.candidateManifests?.length || 0,
    sidePanelWindowId: window.__sidePanelTarget?.windowId,
    messageWindowId: window.__lastWindowId
  }));
  if (completedPanel.candidateCount !== 2 || completedPanel.sidePanelWindowId !== 7 || completedPanel.messageWindowId !== 7) throw new Error(JSON.stringify(completedPanel));
  const tailKinds = await page.$$eval('.media-card', cards => cards.slice(-2).map(card => card.classList.contains('capture')));
  const captureMeta = await page.locator('.media-card.capture').first().locator('.media-meta').textContent();
  if (!tailKinds.every(Boolean) || !captureMeta.includes('재생 녹화') || !captureMeta.includes('실시간') || !captureMeta.includes('1440p')) {
    throw new Error(`Playback-capture cards were not rendered last with their labels: ${captureMeta}`);
  }
  await page.locator('.filter[data-filter="audio"]').click();
  const audioCapture = page.locator('.media-card.capture');
  if (await audioCapture.count() !== 1 || !(await audioCapture.locator('.media-meta').textContent()).includes('오디오 녹화')) {
    throw new Error('The audio filter did not show exactly the audio-only capture card.');
  }
  await page.locator('.filter[data-filter="video"]').click();
  if (await page.locator('.media-card.capture').count() !== 1) throw new Error('The video filter hid the playback-capture card.');
  await page.locator('.media-card.capture .media-action').click();
  await page.waitForFunction(() => window.__queuedJobs === 2);
  const captureJob = await page.evaluate(() => window.__lastJob);
  if (captureJob.kind !== 'capture' || captureJob.expectedDuration !== 1123 || captureJob.captureId !== '2') throw new Error(JSON.stringify(captureJob));
  if (await page.locator('#reelToggle').isVisible()) throw new Error('The short-form controller toggle appeared on an unsupported site.');
  await page.click('#imagesButton');
  await page.waitForFunction(() => window.__galleryRequest);
  const galleryRequest = await page.evaluate(() => ({ ...window.__galleryRequest, panelWindow: window.__sidePanelTarget?.windowId, status: document.getElementById('status').textContent }));
  if (galleryRequest.tabId !== 1 || galleryRequest.windowId !== 7 || galleryRequest.panelWindow !== 7 || !galleryRequest.pageUrl.startsWith('https://')) {
    throw new Error(`Image gallery request was wrong: ${JSON.stringify(galleryRequest)}`);
  }
  const toolbar = await page.evaluate(() => {
    const row = document.querySelector('.heading-actions');
    return { right: row.getBoundingClientRect().right, viewport: innerWidth, height: row.getBoundingClientRect().height };
  });
  if (toolbar.right > toolbar.viewport || toolbar.height > 40) throw new Error(`Popup toolbar overflows with the image button: ${JSON.stringify(toolbar)}`);
  await page.selectOption('#languageSelect', 'en');
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  const english = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    viewport: innerWidth,
    topbarHeight: document.querySelector('.topbar').getBoundingClientRect().height,
    pageCardHeight: document.querySelector('.page-card').getBoundingClientRect().height,
    toolbarRight: document.querySelector('.heading-actions').getBoundingClientRect().right,
    toolbarHeight: document.querySelector('.heading-actions').getBoundingClientRect().height,
    captureMeta: document.querySelector('.media-card.capture .media-meta')?.textContent || '',
    diagnosticState: document.getElementById('diagnosticState').textContent,
    hangul: [...document.querySelectorAll('body *')].filter(node => !node.children.length && /[가-힣]/.test(node.textContent) &&
      // The status line and the stored diagnostic phase were written before the switch, so they keep their language.
      !['pageTitle', 'status'].includes(node.id) && !node.closest('.media-title, #languageSelect, #diagnosticSummary')).map(node => node.textContent.trim()).slice(0, 5)
  }));
  if (english.scrollWidth > english.viewport || english.topbarHeight > 62 || english.pageCardHeight > 50 ||
      english.toolbarRight > english.viewport || english.toolbarHeight > 40 || !english.captureMeta.includes('Playback capture') ||
      english.diagnosticState !== 'Crashed' || english.hangul.length) {
    throw new Error(`English popup is wrong: ${JSON.stringify(english)}`);
  }
  console.log('Long-title popup layout fits:', bounds);
  console.log('English popup switches live and fits:', english);
  console.log('Diagnostic expands only on request:', expandedDiagnostic);
  console.log('Missing content script recovered:', recovery);
  console.log('Popup uses one media-list scrollbar:', scrolling);
  console.log('Already-open side panel did not block a new job:', completedPanel);
} finally { await browser.close(); }
