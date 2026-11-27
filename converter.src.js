import { StreamingFFmpeg as FFmpeg } from './ffmpeg-client.js';
import { createGallery } from './gallery.src.js';

const $ = id => document.getElementById(id);
const SAFE_LIMIT_BYTES = 1024 * 1024 * 1024;
const DIAGNOSTIC_KEY = 'diagnostic:last';
const SIZE_LIMIT_KEY = 'settings:sizeLimitEnabled';
const CAPTURE_PORT_NAME = 'MEDIA_MSE_CAPTURE';
const CAPTURE_ARM_KEY = 'media-catcher:capture-arm';
const CAPTURE_CONNECT_TIMEOUT_MS = 45000;
const CAPTURE_DURATION_TOLERANCE = 2;
const CAPTURE_MAX_RESUMES = 3;
const CAPTURE_MAX_RECONNECTS = 3;
const CAPTURE_RECONNECT_TIMEOUT_MS = 20000;
// Mid-stream, the tail may only be 0.1 s short; after the page ends the stream, allow 1 s for duration metadata drift.
const CAPTURE_END_TOLERANCE = 0.1;
const CAPTURE_END_TOLERANCE_ENDED = 1;
let job;
let active = false;
let loadingJob = false;
let panelTabId = null;
let panelWindowId = null;
let abortController = null;
let runningFFmpeg = null;
let activeDownloadId = null;
let pagePort = null;
let pagePortFailed = false;
let pendingPageFetch = null;
let captureConnection = null;
let pageRequestId = 0;
const pageBlockedOrigins = new Set();
const streamRequestDomains = new Set();
let diagnosticPhase = '대기 중';
let diagnosticDetail = '';
let diagnosticStartedAt = 0;
let diagnosticHeartbeat = null;
let diagnosticWrites = Promise.resolve();
let displayedProgressPhase = '';
let displayedProgressPercent = 0;
let sizeLimitEnabled = true;

function diagnosticMemory() {
  const memory = performance.memory;
  if (!memory) return null;
  return {
    usedBytes: memory.usedJSHeapSize,
    totalBytes: memory.totalJSHeapSize,
    limitBytes: memory.jsHeapSizeLimit
  };
}

function diagnosticJob() {
  if (!job) return null;
  let host = '';
  try { host = new URL(job.url).hostname; } catch { /* Keep signed URLs out of diagnostics. */ }
  return { kind: job.kind, format: job.format, host, frameId: job.frameId };
}

function serializeError(error) {
  if (!error) return null;
  return {
    name: error.name || 'Error',
    message: error.message || String(error),
    stack: String(error.stack || '').slice(0, 4000)
  };
}

function recordDiagnostic(status, error, context = null) {
  const record = {
    version: chrome.runtime.getManifest?.().version || '알 수 없음',
    status,
    phase: context?.phase || diagnosticPhase,
    detail: context?.detail || diagnosticDetail,
    startedAt: diagnosticStartedAt,
    updatedAt: Date.now(),
    job: diagnosticJob(),
    memory: diagnosticMemory(),
    error: serializeError(error),
    userAgent: navigator.userAgent
  };
  diagnosticWrites = diagnosticWrites.catch(() => {}).then(() => chrome.storage.local.set({ [DIAGNOSTIC_KEY]: record }));
  return diagnosticWrites.catch(() => {});
}

function throwIfCanceled() {
  if (abortController?.signal.aborted) throw new DOMException('Download canceled', 'AbortError');
}

function updateWorkLog(phase, detail, logKey = phase) {
  const log = $('workLog');
  let row = [...log.children].find(item => item.dataset.logKey === logKey);
  if (row) {
    row.querySelector('.work-log-detail').textContent = detail;
    row.querySelector('.work-log-time').textContent = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  } else {
    row = document.createElement('div');
    row.className = 'work-log-row';
    row.dataset.phase = phase;
    row.dataset.logKey = logKey;
    const time = document.createElement('span');
    time.className = 'work-log-time';
    time.textContent = new Date().toLocaleTimeString('ko-KR', { hour12: false });
    const message = document.createElement('span');
    message.className = 'work-log-message';
    const name = document.createElement('strong');
    name.textContent = `${phase} · `;
    const description = document.createElement('span');
    description.className = 'work-log-detail';
    description.textContent = detail;
    message.append(name, description);
    row.append(time, message);
    log.append(row);
    while (log.children.length > 50) log.firstElementChild.remove();
  }
  log.scrollTop = log.scrollHeight;
}

function clearWorkLog() {
  $('workLog').replaceChildren();
}

function updateSizeLimitUi() {
  $('sizeLimitEnabled').checked = sizeLimitEnabled;
  $('sizeLimitWarning').classList.toggle('visible', !sizeLimitEnabled);
}

async function loadSizeLimitSetting() {
  try {
    const saved = await chrome.storage.local.get(SIZE_LIMIT_KEY);
    sizeLimitEnabled = saved[SIZE_LIMIT_KEY] !== false;
  } catch { sizeLimitEnabled = true; }
  updateSizeLimitUi();
}

function changeSizeLimitSetting() {
  sizeLimitEnabled = $('sizeLimitEnabled').checked;
  updateSizeLimitUi();
  chrome.storage.local.set({ [SIZE_LIMIT_KEY]: sizeLimitEnabled }).catch(() => {});
  if (active) {
    updateWorkLog('안전 설정', sizeLimitEnabled
      ? '1GB 다운로드 안전 제한을 사용합니다.'
      : '1GB 다운로드 안전 제한을 해제했습니다. 충분한 임시 디스크 공간이 필요합니다.', 'size-limit');
  }
}

function showQueueNotice(queueValue, currentJob = active ? job : null) {
  const queue = Array.isArray(queueValue) ? queueValue : [];
  const notice = $('queueNotice');
  const queued = queue.length;
  notice.textContent = queued
    ? `새 다운로드 ${queued}개가 대기 중입니다. 현재 작업이 끝나면 자동으로 시작합니다.`
    : '';
  notice.classList.toggle('visible', queued > 0);
  $('queueCount').textContent = currentJob ? `진행 1 · 대기 ${queued}` : `대기 ${queued}`;
  const rows = [];
  if (currentJob) {
    const row = document.createElement('li');
    row.className = 'queue-item current';
    const order = document.createElement('span');
    order.className = 'queue-order';
    order.textContent = '▶';
    const title = document.createElement('span');
    title.className = 'queue-item-title';
    title.textContent = currentJob.title || '제목 없는 미디어';
    title.title = title.textContent;
    const state = document.createElement('span');
    state.className = 'queue-item-state';
    state.textContent = '진행 중';
    row.append(order, title, state);
    rows.push(row);
  }
  rows.push(...queue.map((queuedJob, index) => {
    const row = document.createElement('li');
    row.className = 'queue-item waiting';
    const order = document.createElement('span');
    order.className = 'queue-order';
    order.textContent = String(index + 1);
    const title = document.createElement('span');
    title.className = 'queue-item-title';
    title.textContent = queuedJob.title || '제목 없는 미디어';
    title.title = title.textContent;
    const format = document.createElement('span');
    format.className = 'queue-item-format';
    format.textContent = queuedJob.format || '';
    row.append(order, title, format);
    return row;
  }));
  $('queueList').replaceChildren(...rows);
  document.querySelector('.queue-panel').classList.toggle('has-items', rows.length > 0);
}

async function refreshQueueNotice() {
  if (panelWindowId == null) return;
  const key = `job:window:${panelWindowId}`;
  const saved = (await chrome.storage.session.get(key))[key];
  const queue = Array.isArray(saved) ? saved : saved ? [saved] : [];
  showQueueNotice(queue);
}

function progress(phase, percent, detail, logKey = phase) {
  const phaseChanged = diagnosticPhase !== phase;
  const boundedPercent = Math.max(0, Math.min(100, percent));
  if (displayedProgressPhase !== phase) {
    displayedProgressPhase = phase;
    displayedProgressPercent = boundedPercent;
  } else {
    displayedProgressPercent = Math.max(displayedProgressPercent, boundedPercent);
  }
  diagnosticPhase = phase;
  diagnosticDetail = detail;
  $('phase').textContent = phase;
  $('percent').textContent = `${Math.round(displayedProgressPercent)}%`;
  $('bar').style.width = `${displayedProgressPercent}%`;
  $('detail').textContent = detail;
  updateWorkLog(phase, detail, logKey);
  if (active && phaseChanged) recordDiagnostic('running');
}

function formatTransferBytes(bytes) {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)}GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)}MB`;
  return `${Math.max(0, bytes / 1024).toFixed(1)}KB`;
}

function formatRemainingTime(seconds) {
  const value = Math.max(0, Math.ceil(seconds));
  if (value < 60) return `${value}초`;
  if (value < 3600) return `${Math.floor(value / 60)}분 ${value % 60}초`;
  return `${Math.floor(value / 3600)}시간 ${Math.floor((value % 3600) / 60)}분`;
}

function formatElapsedTime(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours ? `${hours}시간` : '', minutes ? `${minutes}분` : '', `${remainder}초`].filter(Boolean).join(' ');
}

function segmentDownloadDetail(stats, trackKey, label, index, count, byteLength, isMediaSegment) {
  const now = performance.now();
  stats.downloadedBytes += byteLength;
  const track = stats.tracks[trackKey];
  if (isMediaSegment) {
    track.completedSegments += 1;
    track.segmentBytes += byteLength;
  }
  stats.samples.push({ at: now, bytes: stats.downloadedBytes });
  while (stats.samples.length > 2 && stats.samples[1].at < now - 15000) stats.samples.shift();
  const baseline = stats.samples[0];
  const sampleSeconds = Math.max(0.1, (now - baseline.at) / 1000);
  const speed = Math.max(0, (stats.downloadedBytes - baseline.bytes) / sampleSeconds);
  const trackAverage = track.completedSegments ? track.segmentBytes / track.completedSegments : 0;
  const trackRemaining = trackAverage * Math.max(0, track.totalSegments - track.completedSegments);
  const allTracksEstimated = Object.values(stats.tracks).every(item => !item.totalSegments || item.completedSegments > 0);
  const estimatedRemaining = Object.values(stats.tracks).reduce((sum, item) => {
    if (!item.completedSegments) return sum;
    return sum + item.segmentBytes / item.completedSegments * Math.max(0, item.totalSegments - item.completedSegments);
  }, 0);
  const estimatedTotal = stats.downloadedBytes + estimatedRemaining;
  const metrics = [`받음 ${formatTransferBytes(stats.downloadedBytes)}`];
  if (allTracksEstimated && estimatedTotal) {
    metrics.push(`전체 예상 ${formatTransferBytes(estimatedTotal)}`, `남음 예상 ${formatTransferBytes(estimatedRemaining)}`);
  } else if (trackAverage) {
    metrics.push(`${label} 예상 ${formatTransferBytes(track.segmentBytes + trackRemaining)}`, '전체 크기 계산 중');
  } else {
    metrics.push('전체 크기 계산 중');
  }
  if (speed) {
    metrics.push(`${formatTransferBytes(speed)}/s`);
    if (allTracksEstimated && estimatedTotal) metrics.push(`예상 시간 ${formatRemainingTime(estimatedRemaining / speed)}`);
    else if (trackAverage) metrics.push(`현재 트랙 예상 시간 ${formatRemainingTime(trackRemaining / speed)}`);
  }
  return `${label} ${index}/${count}개 · ${metrics.join(' · ')}`;
}

function safeUrl(value, base) {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('HTTP(S) 주소만 처리할 수 있습니다.');
  return url.href;
}

function finishPageFetch(bytes, error) {
  const pending = pendingPageFetch;
  if (!pending) return;
  pendingPageFetch = null;
  abortController?.signal.removeEventListener('abort', pending.cancel);
  if (error) pending.reject(error);
  else pending.resolve(bytes);
}

function connectPagePort() {
  if (pagePortFailed || panelTabId == null) return null;
  if (pagePort) return pagePort;
  try {
    const port = chrome.tabs.connect(panelTabId, {
      name: 'MEDIA_PAGE_FETCH',
      frameId: Number.isInteger(job?.frameId) && job.frameId >= 0 ? job.frameId : 0
    });
    port.onMessage.addListener(message => {
      const pending = pendingPageFetch;
      if (!pending || message?.id !== pending.id) return;
      if (message.type === 'ERROR') {
        if (message.blockOrigin) pageBlockedOrigins.add(new URL(pending.url).origin);
        finishPageFetch(null);
        return;
      }
      if (message.type === 'CHUNK') {
        try {
          const binary = atob(message.data);
          const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
          pending.size += bytes.length;
          if (sizeLimitEnabled && pending.size > SAFE_LIMIT_BYTES) {
            port.postMessage({ type: 'CANCEL', id: pending.id });
            finishPageFetch(null, new Error('미디어 크기가 1GB 안전 제한을 초과합니다. 사이드 패널에서 제한을 해제한 뒤 다시 시도할 수 있습니다.'));
            return;
          }
          pending.chunks.push(bytes);
          port.postMessage({ type: 'ACK', id: pending.id });
        } catch { finishPageFetch(null); }
        return;
      }
      if (message.type === 'DONE') {
        const merged = new Uint8Array(pending.size);
        let offset = 0;
        for (const bytes of pending.chunks) { merged.set(bytes, offset); offset += bytes.length; }
        finishPageFetch(merged);
      }
    });
    port.onDisconnect.addListener(() => {
      if (pagePort !== port) return;
      pagePort = null;
      pagePortFailed = true;
      finishPageFetch(null);
    });
    pagePort = port;
    return port;
  } catch {
    pagePortFailed = true;
    return null;
  }
}

async function fetchFromPage(url, cache = 'force-cache') {
  if (pageBlockedOrigins.has(new URL(url).origin)) return null;
  const port = connectPagePort();
  if (!port) return null;
  return new Promise((resolve, reject) => {
    const id = ++pageRequestId;
    const cancel = () => {
      try { port.postMessage({ type: 'CANCEL', id }); } catch { /* Page closed. */ }
      finishPageFetch(null);
    };
    pendingPageFetch = { id, url, chunks: [], size: 0, resolve, reject, cancel };
    abortController?.signal.addEventListener('abort', cancel, { once: true });
    try { port.postMessage({ type: 'FETCH', id, url, cache }); }
    catch { pagePortFailed = true; finishPageFetch(null); }
  });
}

/** Installs (or replaces) a session rule that restores the page Referer on extension-origin fetches to `domains`. */
async function setRefererRule(ruleId, referrer, domains) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [{
      id: ruleId,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: safeUrl(referrer) }] },
      condition: { requestDomains: [...domains], initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] }
    }]
  });
}

async function clearRefererRule(ruleId) {
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
}

async function ensureStreamRequestHeaders(url) {
  if (job?.kind !== 'stream' || !job.referrer) return;
  const domain = new URL(url).hostname;
  if (streamRequestDomains.has(domain)) return;
  streamRequestDomains.add(domain);
  await setRefererRule(2000000 + (panelTabId % 1000000), job.referrer, streamRequestDomains);
}

async function fetchFromExtension(address, asText, cache = 'default') {
  await ensureStreamRequestHeaders(address);
  const response = await fetch(address, { credentials: 'include', cache, redirect: 'follow', signal: abortController?.signal });
  if (!response.ok) throw new Error(`서버가 요청을 거부했습니다 (${response.status}): ${new URL(address).hostname}`);
  return asText ? response.text() : new Uint8Array(await response.arrayBuffer());
}

async function fetchResource(url, asText = false, { fresh = false } = {}) {
  const address = safeUrl(url);
  if (fresh) {
    const current = await fetchFromPage(address, 'no-cache');
    throwIfCanceled();
    if (current) return asText ? new TextDecoder().decode(current) : current;
    let freshError;
    try { return await fetchFromExtension(address, asText, 'no-cache'); }
    catch (error) { freshError = error; }
    const cachedFallback = await fetchFromPage(address, 'force-cache');
    throwIfCanceled();
    if (cachedFallback) return asText ? new TextDecoder().decode(cachedFallback) : cachedFallback;
    throw freshError;
  }
  const cached = await fetchFromPage(address, 'force-cache');
  throwIfCanceled();
  if (cached) return asText ? new TextDecoder().decode(cached) : cached;
  return fetchFromExtension(address, asText);
}

/** Creates a unique OPFS job directory after removing stale directories that share `prefix`. */
async function createTemporaryStorage(prefix = `media-catcher-${panelTabId}-`) {
  if (!navigator.storage?.getDirectory) throw new Error('이 Chrome에서는 대용량 임시 디스크 저장소를 사용할 수 없습니다.');
  const root = await navigator.storage.getDirectory();
  for await (const [name] of root.entries()) {
    if (name.startsWith(prefix)) await root.removeEntry(name, { recursive: true }).catch(() => {});
  }
  const name = `${prefix}${Date.now()}-${crypto.randomUUID()}`;
  const directory = await root.getDirectoryHandle(name, { create: true });
  return { root, name, directory };
}

async function removeTemporaryStorage(storage) {
  if (!storage) return;
  await storage.root.removeEntry(storage.name, { recursive: true }).catch(() => {});
}

async function resolveHlsMedia(url) {
  let current = safeUrl(url);
  let audioUrl = null;
  let selectedVariant = null;
  for (let depth = 0; depth < 3; depth++) {
    const playlist = StreamParser.parseHls(await fetchResource(current, true, { fresh: true }), current, {
      allowMissingEndList: MediaUtils.isCompletedClipHls(current, job.referrer)
    });
    if (playlist.kind === 'media') {
      if (selectedVariant) playlist.selectedVariant = selectedVariant;
      return { url: current, playlist, audioUrl };
    }
    selectedVariant = playlist.variant;
    current = safeUrl(playlist.variant.url);
    audioUrl = playlist.variant.audio || audioUrl;
  }
  throw new Error('HLS 재생목록이 너무 깊게 연결되어 있습니다.');
}

async function inspectHlsMedia(playlist) {
  const probeUrl = playlist.init || playlist.segments[0];
  const keyInfo = playlist.init ? playlist.initKey : playlist.segmentKeys?.[0];
  let bytes = await fetchResource(probeUrl);
  bytes = await decryptHlsSegment(bytes, keyInfo, new Map());
  const info = StreamParser.mediaInfo(bytes, playlist.container);
  if (info.container === 'aac') {
    playlist.container = 'aac';
    playlist.stripPackedAudioMetadata = true;
  }
  return info;
}

function mediaAssetId(url) {
  try { return decodeURIComponent(new URL(url).pathname).match(/\/id\/([^/]+)/)?.[1] || ''; }
  catch { return ''; }
}

function sameMediaAsset(left, right) {
  const leftId = mediaAssetId(left);
  return Boolean(leftId && leftId === mediaAssetId(right));
}

async function relatedHlsMedia(currentUrl, wantedKind) {
  for (const related of job.relatedManifests || []) {
    if (related === currentUrl || !sameMediaAsset(currentUrl, related)) continue;
    try {
      const candidate = await resolveHlsMedia(related);
      const kinds = await inspectHlsMedia(candidate.playlist);
      if (kinds[wantedKind]) return { ...candidate, kinds };
    } catch { /* unrelated, expired, or unsupported playlist */ }
  }
  return null;
}

async function hlsTracks(url) {
  let resolved;
  let firstError;
  for (const candidateUrl of [...new Set([url, ...(job.candidateManifests || [])])]) {
    try { resolved = await resolveHlsMedia(candidateUrl); break; }
    catch (error) { firstError ||= error; }
  }
  if (!resolved) throw firstError || new Error('HLS 재생목록을 읽지 못했습니다.');
  let { url: current, playlist, audioUrl } = resolved;
  if (!audioUrl) {
    for (const related of job.relatedManifests || []) {
      try {
        const candidate = StreamParser.parseHls(await fetchResource(related, true, { fresh: true }), related, {
          allowMissingEndList: MediaUtils.isCompletedClipHls(related, job.referrer)
        });
        const matching = candidate.kind === 'master' && candidate.variants.find(variant => variant.url === current);
        if (matching?.audio) { audioUrl = matching.audio; break; }
      } catch { /* unrelated or inaccessible playlist */ }
    }
  }

  const kinds = await inspectHlsMedia(playlist);
  if (kinds.video && kinds.audio) return { video: playlist, audio: null };
  if (audioUrl && kinds.video) {
    const audio = await resolveHlsMedia(audioUrl);
    const audioKinds = await inspectHlsMedia(audio.playlist);
    if (!audioKinds.audio) throw new Error('별도 오디오 재생목록에서 오디오 트랙을 찾지 못했습니다.');
    return { video: playlist, audio: audio.playlist };
  }
  const groupedCandidates = [{ url: current, playlist, kinds }];
  for (const candidateUrl of job.candidateManifests || []) {
    if (candidateUrl === current) continue;
    try {
      const candidate = await resolveHlsMedia(candidateUrl);
      const candidateKinds = await inspectHlsMedia(candidate.playlist);
      if (candidateKinds.video && candidateKinds.audio) return { video: candidate.playlist, audio: null };
      if (candidateKinds.video && candidate.audioUrl) {
        const candidateAudio = await resolveHlsMedia(candidate.audioUrl);
        const candidateAudioKinds = await inspectHlsMedia(candidateAudio.playlist);
        if (candidateAudioKinds.audio) return { video: candidate.playlist, audio: candidateAudio.playlist };
      }
      groupedCandidates.push({ ...candidate, kinds: candidateKinds });
    } catch { /* try the next variant in this grouped media item */ }
  }
  const groupedVideo = groupedCandidates.find(candidate => candidate.kinds.video);
  const groupedAudio = groupedCandidates.find(candidate => candidate.kinds.audio && candidate !== groupedVideo);
  if (groupedVideo && groupedAudio) return { video: groupedVideo.playlist, audio: groupedAudio.playlist };
  if (kinds.audio && !kinds.video) {
    const video = await relatedHlsMedia(current, 'video');
    if (!video) {
      throw new Error('선택한 HLS는 오디오 전용입니다. 같은 영상의 비디오 재생목록을 찾지 못했습니다. 원본 페이지를 재생한 뒤 미디어 목록을 새로고침하세요.');
    }
    return video.kinds.audio ? { video: video.playlist, audio: null } : { video: video.playlist, audio: playlist };
  }
  if (kinds.video && !kinds.audio) {
    const audio = await relatedHlsMedia(current, 'audio');
    if (!audio) throw new Error('선택한 HLS에 오디오 트랙이 없으며 같은 영상의 오디오 재생목록을 찾지 못했습니다.');
    return { video: playlist, audio: audio.playlist };
  }
  throw new Error('HLS 세그먼트에서 영상 또는 오디오 트랙을 확인하지 못했습니다.');
}

async function getTracks() {
  const manifest = safeUrl(job.url);
  if (job.format === 'HLS') return hlsTracks(manifest);
  if (job.format === 'DASH') return StreamParser.parseDash(await fetchResource(manifest, true, { fresh: true }), manifest);
  throw new Error('지원하지 않는 재생목록 형식입니다.');
}

async function decryptHlsSegment(bytes, keyInfo, keyCache) {
  if (!keyInfo) return bytes;
  let key = keyCache.get(keyInfo.url);
  if (!key) {
    const raw = await fetchResource(keyInfo.url);
    throwIfCanceled();
    if (raw.length !== 16) throw new Error('HLS AES-128 키 길이가 16바이트가 아닙니다.');
    key = await crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt']);
    keyCache.set(keyInfo.url, key);
  }
  const iv = Uint8Array.from(keyInfo.iv.match(/../g), byte => Number.parseInt(byte, 16));
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes);
    throwIfCanceled();
    return new Uint8Array(plain);
  } catch (error) {
    throwIfCanceled();
    throw new Error('HLS AES-128 세그먼트를 복호화하지 못했습니다. 키 또는 IV를 확인하세요.', { cause: error });
  }
}

async function downloadTrack(track, trackKey, label, completed, total, stats, storage, fileName) {
  const urls = track.init ? [track.init, ...track.segments] : track.segments;
  const keys = track.init ? [track.initKey || null, ...(track.segmentKeys || track.segments.map(() => null))] : track.segmentKeys || [];
  const keyCache = new Map();
  const handle = await storage.directory.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  let size = 0;
  try {
    for (let i = 0; i < urls.length; i++) {
      throwIfCanceled();
      let encrypted = await fetchResource(urls[i]);
      let bytes = await decryptHlsSegment(encrypted, keys[i], keyCache);
      if (track.stripPackedAudioMetadata) {
        const info = StreamParser.mediaInfo(bytes, 'aac');
        if (info.container !== 'aac') throw new Error('HLS 오디오 세그먼트 형식이 중간에 변경되었습니다.');
        bytes = bytes.subarray(info.payloadOffset);
      }
      size += bytes.length;
      if (sizeLimitEnabled && stats.downloadedBytes + bytes.length > SAFE_LIMIT_BYTES) {
        throw new Error('미디어 크기가 1GB 안전 제한을 초과합니다. 사이드 패널에서 제한을 해제한 뒤 다시 시도할 수 있습니다.');
      }
      try { await writable.write(bytes); }
      catch (error) {
        if (error?.name === 'QuotaExceededError') throw new Error('브라우저의 임시 디스크 저장 공간이 부족합니다.', { cause: error });
        throw error;
      }
      const detail = segmentDownloadDetail(stats, trackKey, label, i + 1, urls.length, bytes.length, !(track.init && i === 0));
      encrypted = null;
      bytes = null;
      progress('세그먼트 다운로드', 5 + (completed + i + 1) / total * 65, detail);
    }
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return { file: await handle.getFile(), size };
}

function outputName(format) {
  const title = String(job.title || 'media').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'media';
  return `${title}.${format}`;
}

/**
 * Reads one top-level MP4 box by walking box headers only, so a trailing moov (plain MP4) is found without reading
 * the media data. Returns null when the box is missing or larger than `maxBytes`.
 */
async function readTopLevelBox(file, type, maxBytes = 64 * 1024 * 1024) {
  let offset = 0;
  while (offset + 8 <= file.size) {
    const head = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    let size = head.getUint32(0);
    const name = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
    let headerSize = 8;
    if (size === 1 && head.byteLength >= 16) {
      size = Number(head.getBigUint64(8));
      headerSize = 16;
    } else if (size === 0) size = file.size - offset;
    if (size < headerSize) return null;
    if (name === type) return size > maxBytes ? null : new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    offset += size;
  }
  return null;
}

async function validateOutputFile(file, outputFormat, { audioOnly = false } = {}) {
  if (!file.size) throw new Error('완성된 파일이 비어 있습니다.');
  if (outputFormat !== 'mp4') return;
  const moov = await readTopLevelBox(file, 'moov');
  if (!moov) throw new Error('완성된 파일에 트랙 정보(moov)가 없습니다.');
  const tracks = StreamParser.mediaTracks(moov, 'mp4');
  if (audioOnly) {
    if (!tracks.audio) throw new Error('완성된 파일에 오디오 트랙이 없습니다.');
    return;
  }
  if (!tracks.video) throw new Error('완성된 파일에 영상 트랙이 없습니다. 오디오 전용 재생목록이 선택되었을 수 있습니다.');
  if (!tracks.audio) throw new Error('선택한 재생목록에 오디오 트랙이 없습니다. 팝업에서 상위 HLS 재생목록이나 다른 화질 항목을 선택하세요.');
}

async function awaitDownload(id, signal) {
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      chrome.downloads.onChanged.removeListener(listener);
      signal.removeEventListener('abort', canceled);
    };
    const canceled = () => {
      cleanup();
      chrome.downloads.cancel(id).catch(() => {});
      reject(new DOMException('Download canceled', 'AbortError'));
    };
    const listener = delta => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') {
        cleanup();
        resolve();
      } else if (delta.state.current === 'interrupted') {
        cleanup();
        reject(new Error(downloadErrorMessage(delta.error?.current)));
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    signal.addEventListener('abort', canceled, { once: true });
    if (signal.aborted) canceled();
    chrome.downloads.search({ id }).then(([download]) => {
      if (download?.state === 'complete') { cleanup(); resolve(); }
      if (download?.state === 'interrupted') { cleanup(); reject(new Error(downloadErrorMessage(download.error))); }
    }).catch(() => {});
  });
}

function downloadErrorMessage(code) {
  const messages = {
    SERVER_FORBIDDEN: '서버가 다운로드 요청을 거부했습니다 (403). 원본 페이지를 새로고침한 뒤 다시 시도하세요.',
    SERVER_UNAUTHORIZED: '서버 인증 정보가 만료되어 다운로드가 거부되었습니다.',
    SERVER_UNREACHABLE: '미디어 서버에 연결할 수 없습니다.',
    NETWORK_TIMEOUT: '미디어 서버 응답 시간이 초과되었습니다.',
    NETWORK_DISCONNECTED: '네트워크 연결이 끊어져 다운로드가 중단되었습니다.',
    FILE_ACCESS_DENIED: '다운로드 폴더에 파일을 저장할 권한이 없습니다.',
    FILE_NO_SPACE: '다운로드 폴더의 저장 공간이 부족합니다.',
    USER_CANCELED: 'Chrome에서 다운로드가 취소되었습니다.'
  };
  return messages[code] || `Chrome 다운로드가 중단되었습니다${code ? ` (${code})` : ''}.`;
}

const DOWNLOAD_FOLDER = 'Hoardini';

/** Saves a finished job file under the Hoardini folder of the download directory, like gallery and photo saves. */
async function saveBlob(blob, filename) {
  throwIfCanceled();
  progress('파일 저장', 96, 'Chrome 다운로드를 시작하고 있습니다.');
  const blobUrl = URL.createObjectURL(blob);
  const target = `${DOWNLOAD_FOLDER}/${String(filename).replace(/^[\\/]+/, '')}`;
  try {
    const id = await chrome.downloads.download({ url: blobUrl, filename: target, conflictAction: 'uniquify', saveAs: false });
    activeDownloadId = id;
    if (abortController.signal.aborted) await chrome.downloads.cancel(id).catch(() => {});
    throwIfCanceled();
    progress('파일 저장', 98, '다운로드가 완료될 때까지 기다리는 중입니다.');
    await awaitDownload(id, abortController.signal);
    progress('완료', 100, `다운로드 폴더의 ${DOWNLOAD_FOLDER} 폴더에 저장했습니다. · 총 소요시간 ${formatElapsedTime(Date.now() - diagnosticStartedAt)}`);
  } finally { URL.revokeObjectURL(blobUrl); }
}

function directDownloadDetail(receivedBytes, totalBytes) {
  const received = `${(receivedBytes / 1048576).toFixed(1)}MB`;
  if (!totalBytes) return `${received} 받는 중 · 전체 크기 알 수 없음`;
  const ratio = Math.min(1, receivedBytes / totalBytes);
  return `${Math.round(ratio * 100)}% · ${received} / ${(totalBytes / 1048576).toFixed(1)}MB`;
}

async function readResponseBlob(response) {
  const contentType = String(response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  const declaredLength = Number(response.headers.get('content-length'));
  const totalBytes = Number.isFinite(declaredLength) && declaredLength > 0 ? declaredLength : 0;
  if (!response.body) return response.blob();

  const reader = response.body.getReader();
  const chunks = [];
  let receivedBytes = 0;
  let lastUpdate = 0;
  try {
    while (true) {
      throwIfCanceled();
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      receivedBytes += value.byteLength;
      const now = performance.now();
      if (now - lastUpdate >= 100 || (totalBytes && receivedBytes >= totalBytes)) {
        const percent = totalBytes ? 10 + Math.min(1, receivedBytes / totalBytes) * 80 : 10;
        progress('미디어 다운로드', percent, directDownloadDetail(receivedBytes, totalBytes));
        lastUpdate = now;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!receivedBytes) throw new Error('다운로드한 미디어 파일이 비어 있습니다.');
  return new Blob(chunks, { type: contentType });
}

async function downloadDirect() {
  const url = safeUrl(job.url);
  const filename = job.filename || outputName(String(job.format || 'bin').toLowerCase());
  const referrer = job.referrer ? safeUrl(job.referrer) : '';
  const ruleId = 1000000 + (panelTabId % 1000000);
  let ruleAdded = false;
  try {
    if (referrer) {
      const regexFilter = `^${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
      const support = await chrome.declarativeNetRequest.isRegexSupported({ regex: regexFilter });
      if (!support.isSupported) throw new Error(`다운로드 주소 규칙을 만들 수 없습니다: ${support.reason || '지원하지 않는 주소'}`);
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [{
          id: ruleId,
          priority: 1,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: referrer }] },
          condition: { regexFilter, initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] }
        }]
      });
      ruleAdded = true;
    }
    progress('미디어 다운로드', 10, '원본 페이지의 요청 정보로 파일을 받고 있습니다.');
    const response = await fetch(url, { credentials: 'include', redirect: 'follow', signal: abortController.signal });
    if (!response.ok) throw new Error(`서버가 요청을 거부했습니다 (${response.status}): ${new URL(url).hostname}`);
    const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
      throw new Error('서버가 미디어 대신 HTML 문서를 반환했습니다. 원본 페이지를 새로고침한 뒤 다시 시도하세요.');
    }
    const blob = await readResponseBlob(response);
    throwIfCanceled();
    progress('미디어 다운로드', 90, `${(blob.size / 1048576).toFixed(1)}MB 파일을 받았습니다.`);
    await saveBlob(blob, filename);
  } finally {
    if (ruleAdded) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
}

/** Merges the recorded or downloaded tracks with FFmpeg and saves one file; audio-only input becomes .webm or .m4a. */
async function mergeAndSave(input, temporaryStorage, { audioOnly = false } = {}) {
  if (audioOnly && input.length === 1 && input[0].track.container === 'mp4') {
    // The ordered capture is already a valid fragmented MP4. The bundled FFmpeg WASM drops the last short Opus
    // packet when remuxing it, so save the captured bytes unchanged instead.
    progress('파일 저장 준비', 90, '녹화한 오디오를 변환 없이 그대로 저장합니다.');
    await validateOutputFile(input[0].file, 'mp4', { audioOnly: true });
    await saveBlob(input[0].file, outputName('m4a'));
    return;
  }
  progress('변환 엔진 준비', 72, '브라우저에서 FFmpeg를 로드하고 있습니다.');
  const ffmpeg = new FFmpeg();
  runningFFmpeg = ffmpeg;
  ffmpeg.on('progress', ({ progress: ratio }) => {
    if (!abortController.signal.aborted && Number.isFinite(ratio)) progress('파일 합치는 중', 76 + Math.max(0, Math.min(1, ratio)) * 18, '영상과 음성을 하나의 파일로 만들고 있습니다.', 'merge-progress');
  });
  await ffmpeg.load({
    classWorkerURL: chrome.runtime.getURL('ffmpeg-worker.js'),
    coreURL: chrome.runtime.getURL('ffmpeg-core.js'),
    wasmURL: chrome.runtime.getURL('ffmpeg-core.wasm')
  }, { signal: abortController.signal });
  const outputFormat = input.every(item => item.track.container === 'webm') ? 'webm' : 'mp4';
  const args = [];
  await ffmpeg.createDir('/input', { signal: abortController.signal });
  const mounted = await ffmpeg.mount('WORKERFS', {
    blobs: input.map(item => ({ name: item.fileName, data: item.file }))
  }, '/input');
  if (!mounted) throw new Error('대용량 미디어 파일을 변환 엔진에 연결하지 못했습니다.');
  for (const item of input) {
    throwIfCanceled();
    args.push('-i', `/input/${item.fileName}`);
    item.file = null;
  }
  if (audioOnly) {
    // Copy the audio as-is. Plain MP4 (.m4a) is safe because the OPFS output device can seek back for the moov box.
    args.push('-map', '0:a:0', '-c', 'copy');
  } else {
    if (input.length === 2) args.push('-map', '0:v:0', '-map', '1:a:0');
    else args.push('-map', '0:v?', '-map', '0:a?');
    if (outputFormat === 'mp4') {
      // Plain MP4 (sample tables and keyframe index in a trailing moov) seeks in every player; fragmented MP4 made
      // Windows players freeze video after a seek. The OPFS output device seeks back to finalize mdat and moov.
      args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-af', 'aresample=async=1');
    } else args.push('-c', 'copy');
  }
  args.push('-f', outputFormat, '/media-catcher-output');
  progress('파일 합치는 중', 76, '영상과 음성을 하나의 파일로 만들고 있습니다.', 'merge-progress');
  const outputFileName = `output.${outputFormat}`;
  const code = await ffmpeg.execToOpfs(args, temporaryStorage.name, outputFileName, -1, {
    signal: abortController.signal,
    onProgress: size => updateWorkLog('파일 합치는 중',
      `${(size / 1048576).toFixed(1)}MB 출력 중 · 임시 디스크에 바로 기록하고 있습니다.`, 'merge-output')
  });
  if (code !== 0) throw new Error('세그먼트를 합치지 못했습니다. 코덱 또는 세그먼트 형식이 지원되지 않을 수 있습니다.');
  const outputHandle = await temporaryStorage.directory.getFileHandle(outputFileName);
  const outputBlob = await outputHandle.getFile();
  await validateOutputFile(outputBlob, outputFormat, { audioOnly });
  ffmpeg.terminate();
  runningFFmpeg = null;
  await saveBlob(outputBlob, outputName(audioOnly && outputFormat === 'mp4' ? 'm4a' : outputFormat));
}

function storageWriteError(error) {
  if (error?.name === 'QuotaExceededError') return new Error('브라우저의 임시 디스크 저장 공간이 부족합니다.', { cause: error });
  return error;
}

function base64ToBytes(value) {
  const binary = atob(String(value || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function endCaptureConnection() {
  const connection = captureConnection;
  captureConnection = null;
  $('finishCapture').classList.remove('visible');
  $('finishCapture').disabled = false;
  $('captureRealtime').classList.remove('visible');
  if (!connection) return;
  try { connection.port.postMessage({ type: 'stop' }); } catch { /* The page is already gone. */ }
  try { connection.port.disconnect(); } catch { /* The page is already gone. */ }
}

function waitForCapturePort(token, timeoutMs = CAPTURE_CONNECT_TIMEOUT_MS) {
  let cleanup = () => {};
  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('새로고침한 페이지에서 녹화를 시작하지 못했습니다. 페이지에서 영상이 재생되는지 확인한 뒤 다시 시도하세요.'));
    }, timeoutMs);
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Download canceled', 'AbortError'));
    };
    const onConnect = port => {
      if (port.name !== CAPTURE_PORT_NAME || port.sender?.tab?.id !== panelTabId) return;
      const onHello = message => {
        if (message?.type !== 'hello' || message.token !== token) return;
        port.onMessage.removeListener(onHello);
        cleanup();
        resolve(port);
      };
      port.onMessage.addListener(onHello);
    };
    cleanup = () => {
      clearTimeout(timer);
      chrome.runtime.onConnect.removeListener(onConnect);
      abortController?.signal.removeEventListener('abort', onAbort);
    };
    chrome.runtime.onConnect.addListener(onConnect);
    abortController.signal.addEventListener('abort', onAbort, { once: true });
  });
  return { promise, cancel: () => cleanup() };
}

async function armCapture(token) {
  const frameId = Number.isInteger(job.frameId) && job.frameId >= 0 ? job.frameId : 0;
  const value = JSON.stringify({ token, expectedDuration: Number(job.expectedDuration) || 0, mode: 'fast', createdAt: Date.now() });
  try {
    await chrome.scripting.executeScript({
      target: { tabId: panelTabId, frameIds: [frameId] },
      func: (key, data) => { sessionStorage.setItem(key, data); },
      args: [CAPTURE_ARM_KEY, value]
    });
    await chrome.tabs.reload(panelTabId);
  } catch (error) {
    throw new Error(`녹화할 페이지를 준비하지 못했습니다: ${error.message || error}`, { cause: error });
  }
}

function createCaptureRecorder(storage, expectedDuration) {
  const tracks = new Map();
  const buffers = new Map();
  const sessions = new Map();
  const inits = new Map();
  const warnings = new Set();
  const stats = { receivedBytes: 0, samples: [{ at: performance.now(), bytes: 0 }] };

  function warn(key, message) {
    if (warnings.has(key)) return;
    warnings.add(key);
    updateWorkLog('재생 녹화', message, `capture-warning-${warnings.size}`);
  }

  async function trackFor(kind) {
    let track = tracks.get(kind);
    if (track) return track;
    const fileName = `raw-${kind}.bin`;
    const handle = await storage.directory.getFileHandle(fileName, { create: true });
    track = { kind, fileName, handle, writable: await handle.createWritable(), size: 0, entries: [] };
    tracks.set(kind, track);
    return track;
  }

  async function storeUnit(buffer, unit) {
    if (unit.type === 'init') {
      // The init segment's real tracks override the declared MIME (some players label audio buffers as video/mp4).
      const actual = MseCapture.initKinds(unit.bytes, buffer.container);
      const kind = actual.video ? 'video' : actual.audio ? 'audio' : buffer.kind;
      if (kind !== buffer.kind) {
        warn(`kind-${buffer.id}`, `선언된 형식(${buffer.mimeType.slice(0, 60)})과 달리 실제 데이터는 ${kind === 'audio' ? '오디오' : '영상'}입니다. 실제 데이터를 기준으로 녹화합니다.`);
        buffer.kind = kind;
      }
      buffer.initKey = MseCapture.initKey(unit.bytes, buffer.container);
      if (!inits.has(buffer.initKey)) inits.set(buffer.initKey, { bytes: unit.bytes, container: buffer.container });
      return;
    }
    if (!buffer.initKey) {
      warn('no-init', '초기화 정보보다 먼저 들어온 조각을 건너뛰었습니다.');
      return;
    }
    const track = await trackFor(buffer.kind);
    try { await track.writable.write(unit.bytes); }
    catch (error) { throw storageWriteError(error); }
    track.entries.push({
      sessionId: buffer.sessionId,
      initKey: buffer.initKey,
      start: unit.start,
      end: unit.end,
      offset: track.size,
      length: unit.bytes.length
    });
    track.size += unit.bytes.length;
  }

  async function pushUnits(buffer, produce) {
    let units;
    try { units = produce(); }
    catch (error) {
      // Drop the damaged element and wait for the next append that starts at a top-level element.
      buffer.parser = MseCapture.createTrackParser(buffer.container);
      buffer.resyncing = true;
      buffer.parseErrors = (buffer.parseErrors || 0) + 1;
      warn(`parse-${buffer.id}-${buffer.parseErrors}`, `${buffer.kind === 'audio' ? '오디오' : '영상'} 데이터 일부를 해석하지 못해 다음 조각부터 다시 읽습니다: ${error.message}`);
      return;
    }
    for (const unit of units) await storeUnit(buffer, unit);
  }

  function configureBuffer(buffer, mimeType) {
    buffer.kind = MseCapture.kindOf(mimeType);
    buffer.container = MseCapture.containerOf(mimeType);
    buffer.ignored = !buffer.kind || !buffer.container;
    buffer.parser = buffer.ignored ? null : MseCapture.createTrackParser(buffer.container);
    buffer.resyncing = false;
    if (buffer.ignored) warn(`mime-${mimeType}`, `지원하지 않는 재생 형식이라 건너뜁니다: ${String(mimeType).slice(0, 60)}`);
  }

  function addBuffer(message) {
    const buffer = { id: message.bufferId, sessionId: message.sessionId, initKey: null, mimeType: String(message.mimeType || '') };
    configureBuffer(buffer, buffer.mimeType);
    buffers.set(message.bufferId, buffer);
  }

  function resetBuffer(message) {
    const buffer = buffers.get(message.bufferId);
    if (!buffer) return;
    const mimeType = String(message.mimeType || buffer.mimeType);
    if (mimeType !== buffer.mimeType) {
      buffer.mimeType = mimeType;
      buffer.initKey = null;
      configureBuffer(buffer, mimeType);
      return;
    }
    // The page aborted a partial element; restart parsing but keep the current init segment.
    if (!buffer.ignored) buffer.parser = MseCapture.createTrackParser(buffer.container);
    buffer.resyncing = false;
  }

  async function handle(message) {
    if (message?.type === 'session') {
      sessions.set(message.sessionId, { duration: Number(message.duration) || 0 });
    } else if (message?.type === 'buffer') {
      addBuffer(message);
    } else if (message?.type === 'reset') {
      resetBuffer(message);
    } else if (message?.type === 'data') {
      const buffer = buffers.get(message.bufferId);
      if (!buffer || buffer.ignored) return;
      const bytes = base64ToBytes(message.data);
      if (buffer.resyncing) {
        if (!MseCapture.startsUnit(bytes, buffer.container)) return;
        buffer.resyncing = false;
      }
      stats.receivedBytes += bytes.length;
      if (sizeLimitEnabled && stats.receivedBytes > SAFE_LIMIT_BYTES) {
        throw new Error('미디어 크기가 1GB 안전 제한을 초과합니다. 사이드 패널에서 제한을 해제한 뒤 다시 시도할 수 있습니다.');
      }
      if (message.offset) warn('timestamp-offset', '페이지가 재생 시각 보정(timestampOffset)을 사용합니다. 저장된 파일의 시각이 어긋날 수 있습니다.');
      await pushUnits(buffer, () => buffer.parser.push(bytes));
    } else if (message?.type === 'error') {
      throw new Error(String(message.message || '녹화 중 페이지에서 오류가 발생했습니다.'));
    }
  }

  async function flush() {
    for (const buffer of buffers.values()) {
      if (!buffer.ignored) await pushUnits(buffer, () => buffer.parser.flush());
    }
  }

  function matchingSessions() {
    const known = [...sessions.entries()].filter(([, session]) => session.duration > 0);
    const longest = Math.max(0, ...known.map(([, session]) => session.duration));
    const matches = expectedDuration > 0
      ? ([, session]) => Math.abs(session.duration - expectedDuration) <= CAPTURE_DURATION_TOLERANCE
      : ([, session]) => session.duration === longest;
    return { ids: new Set(known.filter(matches).map(([id]) => id)), target: expectedDuration || longest };
  }

  /** `streamEnded` relaxes the tail tolerance once the page signalled the end; mid-stream checks stay strict. */
  function evaluate({ streamEnded = false } = {}) {
    const { ids, target } = matchingSessions();
    const requiredKinds = new Set([...buffers.values()]
      .filter(buffer => !buffer.ignored && ids.has(buffer.sessionId))
      .map(buffer => buffer.kind));
    const kinds = [];
    for (const kind of ['video', 'audio']) {
      const track = tracks.get(kind);
      const entries = track?.entries.filter(entry => ids.has(entry.sessionId)) || [];
      if (!entries.length) continue;
      const group = MseCapture.chooseGroup(entries, target);
      const endTolerance = streamEnded ? CAPTURE_END_TOLERANCE_ENDED : CAPTURE_END_TOLERANCE;
      kinds.push({ kind, track, group, coverage: MseCapture.coverage(group.entries, target, 0.5, endTolerance) });
    }
    const complete = target > 0 && requiredKinds.size > 0 &&
      [...requiredKinds].every(kind => kinds.find(item => item.kind === kind)?.coverage.complete);
    return { target, kinds, complete };
  }

  function report(evaluation, state, notice = '') {
    const covered = evaluation.kinds.length ? Math.min(...evaluation.kinds.map(item => item.coverage.covered)) : 0;
    const ratio = evaluation.kinds.length ? Math.min(...evaluation.kinds.map(item => item.coverage.ratio)) : 0;
    const fast = state?.mode === 'fast';
    const total = evaluation.target ? MseCapture.formatTime(evaluation.target) : '길이 확인 중';
    const parts = [fast ? `빠른 녹화 · 확보 ${MseCapture.formatTime(covered)} / ${total}` : `녹화 ${MseCapture.formatTime(covered)} / ${total}`];
    if (state && !fast) parts.push(`재생 위치 ${MseCapture.formatTime(state.currentTime)}`);
    if (notice) parts.push(notice);
    else if (!fast && state?.paused && !state.ended) parts.push('일시정지됨 · 페이지에서 재생 버튼을 눌러 주세요');
    progress('재생 녹화', 5 + ratio * 80, parts.join(' · '), 'capture-progress');
    const now = performance.now();
    stats.samples.push({ at: now, bytes: stats.receivedBytes });
    while (stats.samples.length > 2 && stats.samples[1].at < now - 10000) stats.samples.shift();
    const baseline = stats.samples[0];
    const speed = Math.max(0, (stats.receivedBytes - baseline.bytes) / Math.max(0.1, (now - baseline.at) / 1000));
    updateWorkLog('재생 녹화', `받음 ${formatTransferBytes(stats.receivedBytes)} · ${formatTransferBytes(speed)}/s`, 'capture-bytes');
  }

  async function writeOrderedTrack(item, index) {
    const init = inits.get(item.group.initKey);
    const ordered = MseCapture.orderUnits(item.group.entries);
    const raw = await item.track.handle.getFile();
    const fileName = `input${index}.${init.container}`;
    const handle = await storage.directory.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(init.bytes);
      for (const entry of ordered) {
        throwIfCanceled();
        await writable.write(raw.slice(entry.offset, entry.offset + entry.length));
      }
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw storageWriteError(error);
    }
    return { kind: item.kind, track: { container: init.container }, file: await handle.getFile(), fileName };
  }

  async function assemble(evaluation) {
    const summary = [...buffers.values()].map(buffer => `${buffer.mimeType.slice(0, 50)} → ${buffer.ignored ? '건너뜀' : buffer.kind === 'audio' ? '오디오' : '영상'}`);
    updateWorkLog('녹화 정리', `녹화한 버퍼 ${summary.length}개: ${summary.join(' / ')}`, 'capture-buffers');
    for (const track of tracks.values()) await track.writable.close();
    const ordered = [...evaluation.kinds].sort((left, right) => (left.kind === 'video' ? 0 : 1) - (right.kind === 'video' ? 0 : 1));
    const input = [];
    for (const [index, item] of ordered.entries()) {
      progress('녹화 정리', 86 + index, `${item.kind === 'audio' ? '오디오' : '영상'} 조각을 시간 순서대로 정리하고 있습니다.`);
      input.push(await writeOrderedTrack(item, index));
    }
    for (const track of tracks.values()) await storage.directory.removeEntry(track.fileName).catch(() => {});
    tracks.clear();
    return input;
  }

  async function abort() {
    for (const track of tracks.values()) await track.writable.abort().catch(() => {});
    tracks.clear();
  }

  return { handle, flush, evaluate, report, assemble, abort };
}

function recordUntilDone(port, recorder) {
  return new Promise((resolve, reject) => {
    let chain = Promise.resolve();
    let latestState = null;
    let settled = false;
    let concluding = false;
    let notice = '';
    let resumeAttempts = 0;
    const send = message => {
      try { port.postMessage(message); } catch { /* The disconnect handler reports the failure. */ }
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      abortController.signal.removeEventListener('abort', onAbort);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => finish(new DOMException('Download canceled', 'AbortError'));
    const onDisconnect = () => finish(Object.assign(
      new Error('녹화 중 페이지와의 연결이 끊어졌습니다. 녹화가 끝날 때까지 탭을 닫거나 다른 페이지로 이동하지 마세요.'),
      { reconnectable: true }
    ));
    const onMessage = message => {
      if (message?.type === 'state') {
        latestState = message;
        send({ type: 'ack' });
        return;
      }
      if (message?.type === 'end') {
        // endOfStream: every byte of that session is already queued ahead of this message.
        chain = chain.then(() => { if (!settled) send({ type: 'ack' }); conclude('stream-end'); }).catch(error => finish(error));
        return;
      }
      if (message?.type === 'fast-done') {
        send({ type: 'ack' });
        conclude('fast-done');
        return;
      }
      if (message?.type === 'fast-stalled') {
        send({ type: 'ack' });
        $('captureRealtime').classList.remove('visible');
        updateWorkLog('재생 녹화', '빠른 녹화가 멈춰 일반 재생 녹화로 전환했습니다. 영상이 끝까지 재생되어야 저장됩니다.', 'capture-mode');
        return;
      }
      chain = chain.then(() => recorder.handle(message)).then(() => { if (!settled) send({ type: 'ack' }); }).catch(error => finish(error));
    };
    const conclude = async reason => {
      if (settled || concluding) return;
      concluding = true;
      try {
        await chain;
        await recorder.flush();
        const evaluation = recorder.evaluate({ streamEnded: reason !== 'complete' });
        if (!evaluation.kinds.length) {
          if (reason === 'manual') finish(new Error('녹화된 데이터가 없습니다. 페이지에서 영상이나 오디오를 재생했는지 확인하세요.'));
          return;
        }
        const gaps = evaluation.kinds.flatMap(item => item.coverage.gaps).sort((left, right) => left[0] - right[0]);
        if (evaluation.complete || reason === 'manual') {
          recorder.report(evaluation, latestState);
          finish(null, { evaluation, gaps: evaluation.complete ? [] : gaps });
          return;
        }
        // An ad or other session ending is not the main video ending; keep recording quietly.
        if (reason === 'stream-end') return;
        if (reason === 'fast-done' && resumeAttempts < CAPTURE_MAX_RESUMES) {
          resumeAttempts++;
          send({ type: 'resume', from: gaps.length ? Math.max(0, gaps[0][0] - 1) : 0 });
          notice = `빠진 구간을 다시 받는 중입니다 (${resumeAttempts}/${CAPTURE_MAX_RESUMES}): ${MseCapture.describeGaps(gaps)}`;
          recorder.report(evaluation, latestState, notice);
          return;
        }
        notice = `재생이 끝났지만 녹화되지 않은 구간이 있습니다: ${MseCapture.describeGaps(gaps)} · 해당 위치를 다시 재생하거나 '지금까지 저장'을 누르세요.`;
        recorder.report(evaluation, latestState, notice);
      } catch (error) {
        finish(error);
      } finally {
        concluding = false;
        if (!settled) $('finishCapture').disabled = false;
      }
    };
    const timer = setInterval(() => {
      if (settled || concluding) return;
      const evaluation = recorder.evaluate();
      if (latestState && !latestState.ended && !resumeAttempts) notice = '';
      recorder.report(evaluation, latestState, notice);
      if (evaluation.complete) conclude('complete');
      else if (latestState?.ended && !latestState.queuedBytes && !notice) conclude('ended');
    }, 1000);
    abortController.signal.addEventListener('abort', onAbort, { once: true });
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    captureConnection = {
      port,
      finish: () => conclude('manual'),
      realtime: () => {
        send({ type: 'mode', mode: 'realtime' });
        updateWorkLog('재생 녹화', '일반 재생 녹화로 전환했습니다. 영상이 끝까지 재생되어야 저장됩니다.', 'capture-mode');
      }
    };
    $('finishCapture').classList.add('visible');
    $('captureRealtime').classList.add('visible');
    send({ type: 'ready' });
  });
}

async function captureMse(storage) {
  const expectedDuration = Number(job.expectedDuration) || 0;
  const token = crypto.randomUUID();
  progress('녹화 준비', 2, '페이지를 새로고침해 영상을 처음부터 녹화할 준비를 합니다.');
  const waiter = waitForCapturePort(token);
  try { await armCapture(token); }
  catch (error) {
    waiter.cancel();
    throw error;
  }
  progress('녹화 준비', 4, '새로고침한 페이지에서 플레이어가 시작되기를 기다리고 있습니다.');
  try {
    let port = await waiter.promise;
    updateWorkLog('재생 녹화', '빠른 녹화: 영상을 재생하지 않고 다음 구간을 미리 받아 옵니다. 탭을 닫지 마세요.', 'capture-guide');
    for (let attempt = 0; ; attempt++) {
      const recorder = createCaptureRecorder(storage, expectedDuration);
      try {
        const result = await recordUntilDone(port, recorder);
        endCaptureConnection();
        const input = await recorder.assemble(result.evaluation);
        return { input, gaps: result.gaps };
      } catch (error) {
        await recorder.abort();
        endCaptureConnection();
        if (!error?.reconnectable || attempt >= CAPTURE_MAX_RECONNECTS) throw error;
        // The site reloaded itself (TikTok does this on first visits); the page stays armed, so start over.
        updateWorkLog('재생 녹화', `페이지가 다시 로드되어 녹화를 처음부터 다시 시작합니다 (${attempt + 1}/${CAPTURE_MAX_RECONNECTS}).`, 'capture-reconnect');
        port = await waitForCapturePort(token, CAPTURE_RECONNECT_TIMEOUT_MS).promise;
      }
    }
  } finally {
    await disarmCapture();
  }
}

/** Removes the capture flag from the page so a later reload by the user does not start copying again. */
async function disarmCapture() {
  const frameId = Number.isInteger(job?.frameId) && job.frameId >= 0 ? job.frameId : 0;
  await chrome.scripting.executeScript({
    target: { tabId: panelTabId, frameIds: [frameId] },
    func: key => { sessionStorage.removeItem(key); },
    args: [CAPTURE_ARM_KEY]
  }).catch(() => {});
}

function cancel() {
  if (!active || !abortController || abortController.signal.aborted) return;
  abortController.abort();
  $('cancel').disabled = true;
  progress('취소 중', 0, '진행 중인 요청과 변환 작업을 중단하고 있습니다.');
  runningFFmpeg?.terminate();
  if (activeDownloadId !== null) chrome.downloads.cancel(activeDownloadId).catch(() => {});
}

async function run() {
  if (active) return;
  active = true;
  gallery.setJobsActive(true);
  clearWorkLog();
  diagnosticStartedAt = Date.now();
  diagnosticPhase = '작업 준비';
  diagnosticDetail = '다운로드 작업을 시작하고 있습니다.';
  updateWorkLog(diagnosticPhase, diagnosticDetail);
  abortController = new AbortController();
  $('cancel').disabled = false;
  $('error').textContent = '';
  $('retry').classList.remove('visible');
  let outcome = 'running';
  let outcomeError = null;
  let failureContext = null;
  let temporaryStorage = null;
  await recordDiagnostic('running');
  diagnosticHeartbeat = setInterval(() => recordDiagnostic('running'), 5000);
  try {
    if (job.kind === 'direct') {
      await downloadDirect();
      outcome = 'completed';
      return;
    }
    if (job.kind === 'capture') {
      progress('임시 저장소 준비', 1, '녹화 데이터를 메모리가 아닌 브라우저 임시 디스크에 저장합니다.');
      temporaryStorage = await createTemporaryStorage();
      const captured = await captureMse(temporaryStorage);
      await mergeAndSave(captured.input, temporaryStorage, { audioOnly: captured.input.every(item => item.kind === 'audio') });
      if (captured.gaps.length) {
        updateWorkLog('완료', `일부 구간이 녹화되지 않은 채 저장했습니다: ${MseCapture.describeGaps(captured.gaps)}`, 'capture-gaps');
        $('detail').textContent += ` · 누락 구간 ${MseCapture.describeGaps(captured.gaps)}`;
      }
      outcome = 'completed';
      return;
    }
    progress('재생목록 확인', 2, '세그먼트 목록을 확인하고 있습니다.');
    const tracks = await getTracks();
    const selectedVariant = tracks.video?.selectedVariant;
    if (selectedVariant?.height) {
      const label = `${selectedVariant.height}p${selectedVariant.frameRate ? Math.round(selectedVariant.frameRate) : ''}`;
      progress('재생목록 확인', 3, `${label} 최고 화질 스트림을 선택했습니다.`, 'selected-quality');
    }
    const selected = Object.entries(tracks).filter(([, track]) => track);
    const total = selected.reduce((sum, [, track]) => sum + track.segments.length + (track.init ? 1 : 0), 0);
    const downloadStats = {
      downloadedBytes: 0,
      tracks: Object.fromEntries(selected.map(([kind, track]) => [kind, {
        completedSegments: 0,
        segmentBytes: 0,
        totalSegments: track.segments.length
      }])),
      samples: [{ at: performance.now(), bytes: 0 }]
    };
    progress('임시 저장소 준비', 4, '세그먼트를 메모리가 아닌 브라우저 임시 디스크에 저장합니다.');
    temporaryStorage = await createTemporaryStorage();
    const input = [];
    let done = 0;
    for (let index = 0; index < selected.length; index++) {
      const [kind, track] = selected[index];
      throwIfCanceled();
      const fileName = `input${index}.${track.container}`;
      const downloaded = await downloadTrack(track, kind, kind === 'audio' ? '오디오' : '동영상', done, total, downloadStats,
        temporaryStorage, fileName);
      done += track.segments.length + (track.init ? 1 : 0);
      input.push({ kind, track, file: downloaded.file, fileName });
    }

    await mergeAndSave(input, temporaryStorage);
    outcome = 'completed';
  } catch (error) {
    if (abortController.signal.aborted) {
      outcome = 'canceled';
      $('error').textContent = '';
      progress('취소됨', 0, '다운로드와 변환을 취소했습니다.');
    } else {
      outcome = 'failed';
      outcomeError = error;
      failureContext = { phase: diagnosticPhase, detail: diagnosticDetail };
      $('error').textContent = error?.message || String(error);
      progress('처리 실패', 0, '오류 내용을 확인한 뒤 다시 시도할 수 있습니다.');
    }
    $('retry').classList.add('visible');
  } finally {
    clearInterval(diagnosticHeartbeat);
    diagnosticHeartbeat = null;
    await recordDiagnostic(outcome, outcomeError, failureContext);
    const finishedPagePort = pagePort;
    pagePort = null;
    try { finishedPagePort?.disconnect(); } catch { /* The media page was closed. */ }
    pagePortFailed = false;
    pendingPageFetch = null;
    pageBlockedOrigins.clear();
    if (streamRequestDomains.size) {
      await clearRefererRule(2000000 + (panelTabId % 1000000)).catch(() => {});
      streamRequestDomains.clear();
    }
    runningFFmpeg?.terminate();
    runningFFmpeg = null;
    endCaptureConnection();
    await removeTemporaryStorage(temporaryStorage);
    activeDownloadId = null;
    abortController = null;
    active = false;
    gallery.setJobsActive(false);
    $('cancel').disabled = true;
    queueMicrotask(() => loadJob(true));
  }
}

const gallery = createGallery({
  $,
  getWindowId: () => panelWindowId,
  createTemporaryStorage,
  removeTemporaryStorage,
  awaitDownload,
  setRefererRule,
  clearRefererRule,
  isSizeLimitEnabled: () => sizeLimitEnabled,
  safeLimitBytes: SAFE_LIMIT_BYTES
});

async function init() {
  await loadSizeLimitSetting();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  panelTabId = tab?.id;
  panelWindowId = tab?.windowId;
  if (panelTabId == null || panelWindowId == null) throw new Error('현재 창과 탭을 찾을 수 없습니다.');
  await loadJob();
  await gallery.start();
}

async function loadJob(quiet = false) {
  if (active || loadingJob || panelWindowId == null) return;
  loadingJob = true;
  try {
    const key = `job:window:${panelWindowId}`;
    const saved = (await chrome.storage.session.get(key))[key];
    const queue = Array.isArray(saved) ? saved : saved ? [saved] : [];
    const next = queue.shift();
    if (!next) {
      job = null;
      showQueueNotice([], null);
      if (!quiet) progress('대기 중', 0, '팝업에서 미디어 항목의 다운로드 버튼을 누르세요.');
      return;
    }
    job = next;
    gallery.showView('jobs');
    if (Number.isInteger(job.tabId)) panelTabId = job.tabId;
    if (queue.length) await chrome.storage.session.set({ [key]: queue });
    else await chrome.storage.session.remove(key);
    showQueueNotice(queue, job);
    $('title').textContent = job.title || '제목 없는 미디어';
    $('url').textContent = job.url;
    $('format').textContent = job.format;
    run();
  } finally {
    loadingJob = false;
  }
}

async function checkForQueuedJob(requestedWindowId = null) {
  if (requestedWindowId != null && requestedWindowId !== panelWindowId) return;
  if (!active && !loadingJob) {
    await loadJob(true);
    return;
  }
  await refreshQueueNotice();
}

async function copyValue(sourceId, buttonId) {
  const value = $(sourceId).textContent;
  if (!value) return;
  const button = $(buttonId);
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = '복사됨';
    setTimeout(() => { button.textContent = '복사'; }, 1200);
  } catch (error) {
    $('error').textContent = `클립보드에 복사할 수 없습니다: ${error.message || error}`;
  }
}

async function copyWorkLog() {
  const lines = [...$('workLog').children].map(row => {
    const time = row.querySelector('.work-log-time')?.textContent || '';
    const phase = row.dataset.phase || '';
    const detail = row.querySelector('.work-log-detail')?.textContent || '';
    return `[${time}] ${phase}: ${detail}`;
  });
  if (!lines.length) return;
  const button = $('copyLog');
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    button.textContent = '복사됨';
    setTimeout(() => { button.textContent = '로그 복사'; }, 1200);
  } catch (error) {
    $('error').textContent = `작업 로그를 복사할 수 없습니다: ${error.message || error}`;
  }
}

$('retry').addEventListener('click', run);
$('cancel').addEventListener('click', cancel);
$('captureRealtime').addEventListener('click', () => {
  if (!captureConnection) return;
  $('captureRealtime').classList.remove('visible');
  captureConnection.realtime();
});
$('finishCapture').addEventListener('click', () => {
  if (!captureConnection) return;
  $('finishCapture').disabled = true;
  captureConnection.finish();
});
$('copyTitle').addEventListener('click', () => copyValue('title', 'copyTitle'));
$('copyUrl').addEventListener('click', () => copyValue('url', 'copyUrl'));
$('copyLog').addEventListener('click', copyWorkLog);
$('sizeLimitEnabled').addEventListener('change', changeSizeLimitSetting);
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'START_STREAM' && Number.isInteger(message.windowId)) checkForQueuedJob(message.windowId).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  const key = `job:window:${panelWindowId}`;
  if (areaName !== 'session' || panelWindowId == null || !changes[key]?.newValue) return;
  const saved = changes[key].newValue;
  const queue = Array.isArray(saved) ? saved : [saved];
  if (active || loadingJob) showQueueNotice(queue);
  else loadJob(true);
});
chrome.tabs.onActivated?.addListener(activeInfo => {
  if (!active && activeInfo.windowId === panelWindowId) checkForQueuedJob().catch(() => {});
});
setInterval(() => checkForQueuedJob().catch(() => {}), 1000);
window.addEventListener('error', event => { if (active) recordDiagnostic('failed', event.error || new Error(event.message)); });
window.addEventListener('unhandledrejection', event => { if (active) recordDiagnostic('failed', event.reason); });
init().catch(error => { $('error').textContent = error.message || String(error); progress('시작 실패', 0, '팝업에서 다시 시도하세요.'); });
