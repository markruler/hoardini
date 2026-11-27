/* Incremental capture recorder: parses relayed appends, stores units in OPFS, and evaluates coverage. */
import * as MseCapture from '../../shared/mse-capture.js';
import { formatTransferBytes } from '../format.js';
import { SAFE_LIMIT_BYTES, state, throwIfCanceled } from '../state.js';
import { storageWriteError } from '../storage/opfs.js';
import { progress } from '../ui/progress.js';
import { updateWorkLog } from '../ui/work-log.js';
import { CAPTURE_DURATION_TOLERANCE, CAPTURE_END_TOLERANCE, CAPTURE_END_TOLERANCE_ENDED } from './constants.js';

function base64ToBytes(value) {
  const binary = atob(String(value || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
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
      if (state.sizeLimitEnabled && stats.receivedBytes > SAFE_LIMIT_BYTES) {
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

export { createCaptureRecorder };
