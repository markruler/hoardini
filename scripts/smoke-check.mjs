/* Optional local browser check for the bundled HLS conversion engine. */
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve(import.meta.dirname, '..');
const fixture = mkdtempSync(join(tmpdir(), 'media-catcher-smoke-'));
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const cancelMode = process.argv.includes('--cancel');
const separateAudioMode = process.argv.includes('--separate-audio');
const variantMode = process.argv.includes('--variant');
const qualityMasterMode = process.argv.includes('--master-quality');
const groupedCandidatesMode = process.argv.includes('--grouped-candidates');
const noAudioMode = process.argv.includes('--no-audio');
const encryptedMode = process.argv.includes('--encrypted');
const manySegmentsMode = process.argv.includes('--many-segments');
const pageCacheMode = process.argv.includes('--page-cache');
const directMode = process.argv.includes('--direct');
const unlimitedMode = process.argv.includes('--unlimited');
let segmentRequested;
const firstSegmentRequest = new Promise(resolveRequest => { segmentRequested = resolveRequest; });
let browser;
let server;

try {
  if (encryptedMode) {
    writeFileSync(join(fixture, 'stream.key'), randomBytes(16));
    writeFileSync(join(fixture, 'key-info.txt'), `stream.key\n${join(fixture, 'stream.key')}\n`);
  }
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15',
    '-c:a', 'aac', '-hls_time', '1', '-hls_list_size', '0',
    ...(encryptedMode ? ['-hls_key_info_file', join(fixture, 'key-info.txt')] : []),
    '-hls_segment_filename', join(fixture, 'segment%03d.ts'),
    join(fixture, 'index.m3u8')
  ]);
  if (directMode) {
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
      '-movflags', '+faststart', join(fixture, 'direct.mp4')
    ]);
  }
  if (manySegmentsMode) {
    const entries = Array.from({ length: 1001 }, () => '#EXTINF:1,\nsegment000.ts');
    writeFileSync(join(fixture, 'index.m3u8'), `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n${entries.join('\n')}\n#EXT-X-ENDLIST\n`);
  }
  if (separateAudioMode) {
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-an',
      '-hls_time', '1', '-hls_list_size', '0',
      '-hls_segment_filename', join(fixture, 'video%03d.ts'),
      join(fixture, 'video.m3u8')
    ]);
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '2', '-c:a', 'aac', '-vn',
      '-hls_time', '1', '-hls_list_size', '0',
      '-hls_segment_filename', join(fixture, 'audio%03d.ts'),
      join(fixture, 'audio.m3u8')
    ]);
    writeFileSync(join(fixture, 'master.m3u8'), '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio",DEFAULT=YES,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1920x1080,FRAME-RATE=60,AUDIO="aud"\nvideo.m3u8\n');
    if (groupedCandidatesMode) writeFileSync(join(fixture, 'incomplete.m3u8'), '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:42\n#EXTINF:1,\nvideo000.ts\n');
  }
  const cachedNames = pageCacheMode ? ['index.m3u8', 'segment000.ts', 'segment001.ts'] : directMode ? ['direct.mp4'] : [];
  const cachedFixtures = Object.fromEntries(cachedNames.map(name => [name, readFileSync(join(fixture, name)).toString('base64')]));
  server = createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).slice(1);
    const media = /^(index|master|video|audio|incomplete)\.m3u8$/.test(name) || /^(segment|video|audio)\d+\.ts$/.test(name) || name === 'stream.key' || name === 'direct.mp4';
    const asset = /^(src\/panel\/panel\.(html|css)|generated\/(panel|ffmpeg-worker|ffmpeg-core)\.js|generated\/ffmpeg-core\.wasm)$/.test(name);
    if (!media && !asset) { response.writeHead(404).end(); return; }
    if (pageCacheMode && media) { response.writeHead(410).end(); return; }
    if (directMode && name === 'direct.mp4') { response.writeHead(403, { 'Content-Type': 'text/html' }).end('<html>denied</html>'); return; }
    const data = readFileSync(join(media ? fixture : project, name));
    const mime = name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl'
      : name.endsWith('.ts') ? 'video/mp2t'
      : name.endsWith('.key') ? 'application/octet-stream'
      : name.endsWith('.wasm') ? 'application/wasm'
      : name.endsWith('.js') ? 'text/javascript'
      : name.endsWith('.css') ? 'text/css' : 'text/html';
    response.writeHead(200, { 'Content-Type': mime });
    if (cancelMode && name.endsWith('.ts')) {
      segmentRequested();
      setTimeout(() => response.end(data), 3000);
    } else if (separateAudioMode && name.startsWith('video') && name.endsWith('.ts')) {
      setTimeout(() => response.end(data), 25);
    } else response.end(data);
  });
  await new Promise(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  const page = await browser.newPage();
  page.on('console', message => { if (message.type() === 'error') console.error('browser:', message.text()); });
  page.on('pageerror', error => console.error('page:', error.message));
  await page.addInitScript(({ origin, separateAudioMode, variantMode, qualityMasterMode, groupedCandidatesMode, noAudioMode, manySegmentsMode, pageCacheMode, directMode, unlimitedMode, cachedFixtures }) => {
    const listeners = new Set();
    const originalFetch = window.fetch.bind(window);
    window.__directProgress = [];
    window.__segmentDetails = [];
    window.__mergePercents = [];
    window.__copiedValues = [];
    window.__queueNotices = [];
    window.__queueTitles = [];
    window.__waitingQueueTitles = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async value => { window.__copiedValues.push(value); } }
    });
    document.addEventListener('DOMContentLoaded', () => {
      const detail = document.getElementById('detail');
      const phase = document.getElementById('phase');
      const percent = document.getElementById('percent');
      const queueNotice = document.getElementById('queueNotice');
      const queueList = document.getElementById('queueList');
      const capture = () => {
        if (detail.textContent.includes(' / ') && !window.__directProgress.includes(detail.textContent)) window.__directProgress.push(detail.textContent);
        if (phase.textContent === '세그먼트 다운로드' &&
            (detail.textContent.includes('전체 예상') || detail.textContent.includes('전체 크기 계산 중')) &&
            !window.__segmentDetails.includes(detail.textContent)) {
          window.__segmentDetails.push(detail.textContent);
        }
      };
      const captureQueue = () => {
        if (queueNotice.textContent && !window.__queueNotices.includes(queueNotice.textContent)) window.__queueNotices.push(queueNotice.textContent);
        for (const item of queueList.querySelectorAll('.queue-item-title')) {
          if (item.textContent && !window.__queueTitles.includes(item.textContent)) window.__queueTitles.push(item.textContent);
        }
        for (const item of queueList.querySelectorAll('.queue-item.waiting .queue-item-title')) {
          if (item.textContent && !window.__waitingQueueTitles.includes(item.textContent)) window.__waitingQueueTitles.push(item.textContent);
        }
      };
      const captureMergeProgress = () => {
        if (phase.textContent !== '파일 합치는 중') return;
        const value = Number.parseInt(percent.textContent, 10);
        if (Number.isFinite(value)) window.__mergePercents.push(value);
      };
      capture();
      new MutationObserver(capture).observe(detail, { childList: true, characterData: true, subtree: true });
      new MutationObserver(captureQueue).observe(queueNotice, { childList: true, characterData: true, subtree: true });
      new MutationObserver(captureQueue).observe(queueList, { childList: true, characterData: true, subtree: true });
      new MutationObserver(captureMergeProgress).observe(phase, { childList: true, characterData: true, subtree: true });
      new MutationObserver(captureMergeProgress).observe(percent, { childList: true, characterData: true, subtree: true });
    });
    const job = {
      kind: directMode ? 'direct' : 'stream',
      tabId: 1,
      url: directMode ? `${origin}/direct.mp4` : `${origin}/${groupedCandidatesMode ? 'incomplete' : qualityMasterMode ? 'master' : variantMode || noAudioMode ? 'video' : separateAudioMode ? 'master' : 'index'}.m3u8`,
      title: 'Smoke test', format: directMode ? 'MP4' : 'HLS',
      filename: directMode ? 'Smoke test.mp4' : undefined,
      referrer: `${origin}/player`,
      candidateManifests: groupedCandidatesMode ? [`${origin}/incomplete.m3u8`, `${origin}/video.m3u8`, `${origin}/index.m3u8`] : [],
      relatedManifests: variantMode ? [`${origin}/master.m3u8`] : []
    };
    const laterJob = { ...job, title: 'Post-completion smoke test', filename: 'Post-completion smoke test.mp4' };
    const recoveryJob = { ...job, title: 'Polling recovery smoke test', filename: 'Polling recovery smoke test.mp4' };
    let storedJobs = [job];
    const localStored = unlimitedMode ? { 'settings:sizeLimitEnabled': false } : {};
    const storageListeners = new Set();
    const updateStoredJobs = (next, notify = true) => {
      const oldValue = storedJobs;
      storedJobs = next;
      const change = { 'job:window:1': { oldValue, newValue: storedJobs.length ? storedJobs : undefined } };
      if (notify) queueMicrotask(() => storageListeners.forEach(listener => listener(change, 'session')));
    };
    window.__expectedDownloads = directMode ? 3 : 1;
    let activeRule = null;
    window.fetch = async (input, options) => {
      const url = typeof input === 'string' ? input : input.url;
      const refererHeader = activeRule?.action?.requestHeaders?.find(header => header.header.toLowerCase() === 'referer');
      const ruleMatches = activeRule?.condition?.regexFilter
        ? new RegExp(activeRule.condition.regexFilter).test(url)
        : activeRule?.condition?.requestDomains?.includes(new URL(url).hostname);
      if (directMode && url === `${origin}/direct.mp4`) {
        if (refererHeader?.value !== `${origin}/player` || !ruleMatches) {
          return new Response('<html>forbidden</html>', { status: 403, headers: { 'Content-Type': 'text/html' } });
        }
        const bytes = Uint8Array.from(atob(cachedFixtures['direct.mp4']), character => character.charCodeAt(0));
        const chunkSize = Math.ceil(bytes.length / 3);
        const stream = new ReadableStream({
          start(controller) {
            let offset = 0;
            const push = () => {
              if (offset >= bytes.length) { controller.close(); return; }
              controller.enqueue(bytes.slice(offset, offset + chunkSize));
              offset += chunkSize;
              setTimeout(push, 120);
            };
            push();
          }
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length) } });
      }
      if (!directMode && url.startsWith(origin) && /\.(?:m3u8|ts|key)$/.test(new URL(url).pathname) &&
          (refererHeader?.value !== `${origin}/player` || !ruleMatches)) {
        return new Response('<html>not found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } });
      }
      return originalFetch(input, options);
    };
    window.chrome = {
      tabs: {
        query: async () => [{ id: 1, windowId: 1 }],
        connect: pageCacheMode ? () => {
          const messages = new Set();
          const disconnects = new Set();
          let pending;
          return {
            onMessage: { addListener: listener => messages.add(listener) },
            onDisconnect: { addListener: listener => disconnects.add(listener) },
            disconnect: () => disconnects.forEach(listener => listener()),
            postMessage(message) {
              if (message.type === 'FETCH') {
                const name = new URL(message.url).pathname.slice(1);
                const data = cachedFixtures[name];
                pending = data ? { id: message.id, data } : null;
                queueMicrotask(() => messages.forEach(listener => listener(
                  data ? { type: 'CHUNK', id: message.id, data } : { type: 'ERROR', id: message.id }
                )));
              } else if (message.type === 'ACK' && pending?.id === message.id) {
                queueMicrotask(() => messages.forEach(listener => listener({ type: 'DONE', id: message.id })));
                pending = null;
              }
            }
          };
        } : undefined
      },
      i18n: { getUILanguage: () => 'ko-KR' },
      storage: {
        local: {
          get: async key => ({ [key]: localStored[key] }),
          set: async value => { Object.assign(localStored, value); }
        },
        session: {
          get: async () => ({ 'job:window:1': storedJobs }),
          set: async value => { updateStoredJobs(value['job:window:1'] || []); },
          remove: async () => { updateStoredJobs([]); }
        },
        onChanged: { addListener: listener => storageListeners.add(listener) }
      },
      runtime: {
        getURL: path => `${origin}/${path}`,
        onMessage: { addListener: () => {} }
      },
      declarativeNetRequest: {
        isRegexSupported: async () => ({ isSupported: true }),
        updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
          if (activeRule && removeRuleIds.includes(activeRule.id)) {
            activeRule = null;
            window.__refererRuleRemoved = true;
          }
          if (addRules.length) {
            activeRule = addRules[0];
            window.__refererRuleAdded = true;
          }
        }
      },
      downloads: {
        onChanged: { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener) },
        search: async () => [{ state: 'in_progress' }],
        cancel: async () => {},
        download: async ({ url, filename }) => {
          if (!String(filename).startsWith('Hoardini/')) throw new Error(`Downloads must go to the Hoardini folder: ${filename}`);
          const output = await originalFetch(url).then(response => response.arrayBuffer());
          if (!directMode) {
            const view = new DataView(output);
            let offset = 0;
            let invalidBox = '';
            while (offset + 8 <= output.byteLength) {
              let size = view.getUint32(offset);
              const type = String.fromCharCode(...new Uint8Array(output, offset + 4, 4));
              let header = 8;
              if (size === 1 && offset + 16 <= output.byteLength) {
                size = Number(view.getBigUint64(offset + 8));
                header = 16;
              } else if (size === 0) {
                if (type !== 'mdat') invalidBox = `zero-sized ${type}`;
                size = output.byteLength - offset;
              }
              if (size < header || offset + size > output.byteLength) { invalidBox ||= `invalid ${type}`; break; }
              offset += size;
            }
            window.__invalidTopLevelBox = invalidBox || (offset === output.byteLength ? '' : 'trailing bytes');
          }
          window.__downloadCount = (window.__downloadCount || 0) + 1;
          if (directMode && window.__downloadCount === 1) setTimeout(() => updateStoredJobs([laterJob]), 25);
          if (directMode && window.__downloadCount === 2) setTimeout(() => updateStoredJobs([recoveryJob], false), 250);
          window.__outputBytes = output.byteLength;
          if (!manySegmentsMode) window.__outputData = Array.from(new Uint8Array(output));
          setTimeout(() => listeners.forEach(listener => listener({ id: 1, state: { current: 'in_progress' } })), 25);
          setTimeout(() => listeners.forEach(listener => listener({ id: 1, state: { current: 'complete' } })), 100);
          return 1;
        }
      }
    };
  }, { origin, separateAudioMode, variantMode, qualityMasterMode, groupedCandidatesMode, noAudioMode, manySegmentsMode, pageCacheMode, directMode, unlimitedMode, cachedFixtures });
  await page.goto(`${origin}/src/panel/panel.html`);
  if (unlimitedMode) {
    await page.waitForFunction(() => !document.getElementById('sizeLimitEnabled').checked && document.getElementById('sizeLimitWarning').classList.contains('visible'));
  }
  if (cancelMode) {
    await firstSegmentRequest;
    await page.click('#cancel');
  }
  await page.waitForFunction(() => ['완료', '취소됨', '처리 실패', '시작 실패'].includes(document.getElementById('phase').textContent),
    null, { timeout: 120000 });
  if (directMode) {
    // The third job is inserted without a storage event, so only the panel's 1 s queue poll can start it.
    await page.waitForFunction(() => window.__downloadCount === 3 && document.getElementById('phase').textContent === '완료',
      null, { timeout: 15000 });
  }
  if (!directMode) {
    await page.waitForFunction(async () => {
      const root = await navigator.storage.getDirectory();
      for await (const [name] of root.entries()) if (name.startsWith('media-catcher-1-')) return false;
      return true;
    });
  }
  await page.click('#copyTitle');
  await page.click('#copyUrl');
  await page.click('#copyLog');
  await page.waitForFunction(() => window.__copiedValues.length === 3);
  const result = await page.evaluate(() => ({
    phase: document.getElementById('phase').textContent,
    error: document.getElementById('error').textContent,
    bytes: window.__outputBytes || 0,
    downloadCount: window.__downloadCount || 0,
    copiedValues: window.__copiedValues || [],
    directProgress: window.__directProgress || [],
    segmentDetails: window.__segmentDetails || [],
    mergePercents: window.__mergePercents || [],
    queueNotices: window.__queueNotices || [],
    queueTitles: window.__queueTitles || [],
    waitingQueueTitles: window.__waitingQueueTitles || [],
    panelContext: document.querySelector('.panel-context')?.textContent || '',
    sizeLimitChecked: document.getElementById('sizeLimitEnabled').checked,
    sizeLimitWarning: document.getElementById('sizeLimitWarning').textContent,
    refererRuleAdded: window.__refererRuleAdded || false,
    refererRuleRemoved: window.__refererRuleRemoved || false,
    invalidTopLevelBox: window.__invalidTopLevelBox || ''
  }));
  if (cancelMode) {
    if (result.phase !== '취소됨' || result.bytes) throw new Error(JSON.stringify(result));
    console.log('HLS conversion canceled during segment fetch.');
  } else if (noAudioMode) {
    if (result.phase !== '처리 실패' || !result.error.includes('오디오 트랙') || result.bytes) throw new Error(JSON.stringify(result));
    console.log('Video-only HLS correctly reported missing audio.');
  } else {
    if (result.copiedValues.length !== 3 || result.copiedValues.some(value => !value) || !result.copiedValues[2].includes('완료')) {
      throw new Error(JSON.stringify(result));
    }
    if (!directMode && (!result.copiedValues[2].includes('영상과 음성을 하나의 파일로 만들고 있습니다.') ||
        !result.copiedValues[2].includes('임시 디스크에 바로 기록하고 있습니다.'))) throw new Error(JSON.stringify(result));
    if (qualityMasterMode && !result.copiedValues[2].includes('1080p60 최고 화질 스트림을 선택했습니다.')) throw new Error(JSON.stringify(result));
    if (!result.copiedValues[2].includes('총 소요시간')) throw new Error(JSON.stringify(result));
    if (!directMode && result.invalidTopLevelBox) throw new Error(`Invalid MP4 structure: ${result.invalidTopLevelBox}`);
    if (!directMode && (result.mergePercents.length === 0 || result.mergePercents.some((value, index) => index > 0 && value < result.mergePercents[index - 1]))) {
      throw new Error(`Merge progress moved backward: ${JSON.stringify(result.mergePercents)}`);
    }
    if (!directMode && !result.segmentDetails.some(detail => detail.includes('받음 ') && detail.includes('전체 예상 ') &&
        detail.includes('남음 예상 ') && detail.includes('/s') && detail.includes('예상 시간 '))) throw new Error(JSON.stringify(result));
    if (separateAudioMode && variantMode &&
        (!result.segmentDetails.some(detail => detail.startsWith('동영상 ') && detail.includes('동영상 예상 ') && detail.includes('전체 크기 계산 중')) ||
         !result.segmentDetails.some(detail => detail.startsWith('오디오 ') && detail.includes('전체 예상 ')))) {
      throw new Error(`Track-specific size estimates were not shown: ${JSON.stringify(result.segmentDetails)}`);
    }
    if (result.phase !== '완료' || result.bytes < 1000) throw new Error(JSON.stringify(result));
    if (!result.panelContext.includes('Chrome 사이드 패널')) throw new Error(JSON.stringify(result));
    if (unlimitedMode && (result.sizeLimitChecked || !result.sizeLimitWarning.includes('임시 디스크'))) throw new Error(JSON.stringify(result));
    if (directMode && (result.downloadCount !== 3 ||
        !result.queueNotices.some(message => message.includes('새 다운로드 1개')) ||
        !result.queueTitles.includes('Smoke test') ||
        !result.waitingQueueTitles.includes('Post-completion smoke test'))) throw new Error(JSON.stringify(result));
    if (directMode && (!result.refererRuleAdded || !result.refererRuleRemoved)) throw new Error(JSON.stringify(result));
    if (directMode && !result.directProgress.some(detail => /^\d+% · .* \/ .*MB$/.test(detail))) throw new Error(JSON.stringify(result));
    if (manySegmentsMode) {
      console.log(`HLS conversion completed with 1001 segments in Chrome (${result.bytes} bytes).`);
    } else {
      const output = await page.evaluate(() => window.__outputData);
      const outputPath = join(fixture, 'output.mp4');
      writeFileSync(outputPath, Buffer.from(output));
      if (!directMode) {
        const bytes = readFileSync(outputPath);
        const topLevel = [];
        for (let offset = 0; offset + 8 <= bytes.length;) {
          let size = bytes.readUInt32BE(offset);
          topLevel.push(bytes.toString('latin1', offset + 4, offset + 8));
          if (size === 1) size = Number(bytes.readBigUInt64BE(offset + 8));
          if (!size) break;
          offset += size;
        }
        if (topLevel.includes('moof') || !bytes.includes(Buffer.from('stss'))) throw new Error(`Output is not a seekable plain MP4: ${topLevel.join(',')}`);
      }
      const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', outputPath], { encoding: 'utf8' })).streams;
      if (!streams.some(stream => stream.codec_type === 'video') || !streams.some(stream => stream.codec_type === 'audio')) {
        throw new Error(`Output is missing a media track: ${JSON.stringify(streams)}`);
      }
    console.log(`${directMode ? 'Referer-protected direct download' : 'HLS conversion'} completed in Chrome (${result.bytes} bytes): ${streams.map(stream => stream.codec_type + '/' + stream.codec_name).join(', ')}`);
    }
  }
} finally {
  if (browser) await browser.close();
  if (server) await new Promise(resolveServer => server.close(resolveServer));
  if (!resolve(fixture).startsWith(resolve(tmpdir()) + '\\')) throw new Error(`Unsafe cleanup path: ${fixture}`);
  rmSync(fixture, { recursive: true, force: true });
}
