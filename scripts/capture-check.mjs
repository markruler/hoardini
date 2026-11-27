/* Optional Chromium check: the unpacked extension records an MSE player end to end and saves one file. */
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve(import.meta.dirname, '..');
const unpacked = join(project, 'dist', 'unpacked');
const fixture = mkdtempSync(join(tmpdir(), 'media-catcher-capture-'));
const profile = mkdtempSync(join(tmpdir(), 'media-catcher-capture-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'media-catcher-capture-downloads-'));
const mp4Mode = process.argv.includes('--mp4');
const fastMode = process.argv.includes('--fast');
const audioOnlyMode = process.argv.includes('--audio-only');
// --reload: the armed page reloads itself once shortly after loading, like TikTok on a first visit.
const reloadMode = process.argv.includes('--reload');
// --mislabeled: the audio SourceBuffer is declared as video/webm; codecs="opus", as some players do.
const mislabeledMode = process.argv.includes('--mislabeled');
const DURATION = fastMode ? 30 : 6;
const LOOKAHEAD_SECONDS = 3;

function encode(args, output) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, join(fixture, output)]);
}

/** Decodes the first video or audio stream and returns one `{ duration, hash }` entry per decoded frame. */
function decodedFrameHashes(path, streamType) {
  const output = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-map', `0:${streamType}:0`, '-f', 'framemd5', '-'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return output.split('\n').filter(line => line && !line.startsWith('#')).map(line => {
    const fields = line.split(',').map(field => field.trim());
    return { duration: Number(fields[3]), hash: fields[5] };
  });
}

function assertSameFrames(label, source, output) {
  if (source.length !== output.length) {
    throw new Error(`${label} frame count differs: source ${source.length}, output ${output.length}.`);
  }
  const mismatch = source.findIndex((frame, index) => frame.hash !== output[index].hash);
  if (mismatch >= 0) throw new Error(`${label} frame ${mismatch} differs from the source.`);
}

if (mp4Mode) {
  // Open-source Chromium lacks H.264/AAC, so the fragmented-MP4 path uses VP9 and Opus inside MP4.
  encode(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', String(DURATION), '-c:v', 'libvpx-vp9', '-deadline', 'realtime',
    '-cpu-used', '8', '-g', '30', '-an', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4'], 'video.media');
  encode(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(DURATION), '-c:a', 'libopus', '-vn',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mp4'], 'audio.media');
} else {
  encode(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', String(DURATION), '-c:v', 'libvpx-vp9', '-deadline', 'realtime',
    '-cpu-used', '8', '-g', '30', '-an', '-cluster_time_limit', '1000', '-f', 'webm'], 'video.media');
  encode(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(DURATION), '-c:a', 'libopus', '-vn',
    '-cluster_time_limit', '1000', '-f', 'webm'], 'audio.media');
}
const allTracks = mp4Mode
  ? [{ url: '/video.media', mime: 'video/mp4; codecs="vp09.00.10.08"' }, { url: '/audio.media', mime: 'audio/mp4; codecs="opus"' }]
  : [{ url: '/video.media', mime: 'video/webm; codecs="vp9"' }, { url: '/audio.media', mime: 'audio/webm; codecs="opus"' }];
// --audio-only plays only the audio track through an <audio> element, like a music player.
const labeledTracks = mislabeledMode ? allTracks.map(track => (track.mime.startsWith('audio/') ? { ...track, mime: track.mime.replace('audio/', 'video/') } : track)) : allTracks;
const tracks = audioOnlyMode ? allTracks.filter(track => track.mime.startsWith('audio/')) : labeledTracks;
const mediaTag = audioOnlyMode ? 'audio' : 'video';

// The default player appends small partial chunks and then re-appends the whole stream to exercise de-duplication.
// The --fast player buffers only a few seconds ahead of the playhead, like YouTube, so only seeking can finish early.
const playerHtml = `<!doctype html><title>Capture fixture</title><${mediaTag} id="v" muted playsinline width="320" height="180"></${mediaTag}>
<script>
if (${reloadMode} && sessionStorage.getItem('media-catcher:capture-arm') && !sessionStorage.getItem('fixture-reloaded')) {
  sessionStorage.setItem('fixture-reloaded', '1');
  setTimeout(() => location.reload(), 1500);
}
const tracks = ${JSON.stringify(tracks)};
const fastMode = ${fastMode};
const lookahead = ${LOOKAHEAD_SECONDS};
const video = document.getElementById('v');
const mediaSource = new MediaSource();
video.src = URL.createObjectURL(mediaSource);
mediaSource.addEventListener('sourceopen', async () => {
  if (!tracks.every(track => MediaSource.isTypeSupported(track.mime))) { document.title = 'unsupported'; return; }
  const data = await Promise.all(tracks.map(track => fetch(track.url).then(response => response.arrayBuffer())));
  const buffers = tracks.map(track => mediaSource.addSourceBuffer(track.mime));
  const append = (buffer, bytes) => new Promise((done, fail) => {
    buffer.addEventListener('updateend', done, { once: true });
    buffer.addEventListener('error', fail, { once: true });
    buffer.appendBuffer(bytes);
  });
  if (fastMode) {
    const offsets = buffers.map(() => 0);
    const bufferedEnd = buffer => buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : 0;
    let pumping = false;
    const pump = async () => {
      if (pumping) return;
      pumping = true;
      try {
        for (let index = 0; index < buffers.length; index++) {
          const bytes = new Uint8Array(data[index]);
          while (offsets[index] < bytes.length && bufferedEnd(buffers[index]) < video.currentTime + lookahead) {
            await append(buffers[index], bytes.slice(offsets[index], offsets[index] + 7000));
            offsets[index] += 7000;
          }
        }
        if (offsets.every((offset, index) => offset >= data[index].byteLength) && mediaSource.readyState === 'open') mediaSource.endOfStream();
      } finally { pumping = false; }
    };
    setInterval(pump, 100);
    video.addEventListener('seeking', pump);
    await pump();
    video.play().catch(() => {});
    return;
  }
  const firstMediaOffset = bytes => {
    for (let offset = 0; offset + 8 <= bytes.length; offset++) {
      const id = (bytes[offset] << 24 | bytes[offset + 1] << 16 | bytes[offset + 2] << 8 | bytes[offset + 3]) >>> 0;
      if (id === 0x1f43b675) return offset;
      if (String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === 'moof') return offset;
    }
    return -1;
  };
  for (let round = 0; round < 2; round++) {
    for (let index = 0; index < buffers.length; index++) {
      const bytes = new Uint8Array(data[index]);
      if (round === 1) {
        // Like YouTube after a seek: start a cluster, abort it midway, then restart from the init segment.
        const media = firstMediaOffset(bytes);
        await append(buffers[index], bytes.slice(0, media + 3000));
        buffers[index].abort();
      }
      for (let offset = 0; offset < bytes.length; offset += 7000) await append(buffers[index], bytes.slice(offset, offset + 7000));
    }
  }
  mediaSource.endOfStream();
  video.play().catch(() => {});
});
</script>`;

const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path === '/player') { response.writeHead(200, { 'Content-Type': 'text/html' }).end(playerHtml); return; }
  if (path === '/video.media' || path === '/audio.media') {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(readFileSync(join(fixture, path.slice(1))));
    return;
  }
  response.writeHead(404).end();
});

let context;
try {
  await new Promise(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
  const origin = `http://127.0.0.1:${server.address().port}`;
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    downloadsPath: downloads,
    args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`, '--autoplay-policy=no-user-gesture-required']
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  // The checks match Korean UI text; pin the language so an English test browser does not switch it.
  await worker.evaluate(() => chrome.storage.local.set({ 'settings:language': 'ko' }));
  const extensionId = new URL(worker.url()).host;
  const player = await context.newPage();
  player.on('pageerror', error => console.error('player:', error.message));
  await player.goto(`${origin}/player`);
  await player.waitForFunction(() => document.title === 'unsupported' || document.getElementById('v').readyState > 0);
  if (await player.title() === 'unsupported') throw Object.assign(new Error('unsupported codecs'), { skipped: true });

  const card = await worker.evaluate(async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const all = await chrome.storage.local.get(null);
      for (const [key, items] of Object.entries(all)) {
        const capture = key.startsWith('media:') && items.find(item => item.kind === 'capture');
        if (capture) return { tabId: Number(key.slice(6)), item: capture };
      }
      await new Promise(done => setTimeout(done, 100));
    }
    return null;
  });
  if (!card) throw new Error('The popup capture card was not stored for the MSE player.');
  if (Math.abs(card.item.duration - DURATION) > 0.5) throw new Error(`Unexpected capture duration: ${card.item.duration}`);
  if (Boolean(card.item.audioOnly) !== audioOnlyMode) throw new Error(`Capture card audioOnly flag is wrong: ${JSON.stringify(card.item)}`);

  const panel = await context.newPage();
  panel.on('pageerror', error => console.error('panel:', error.message));
  await panel.goto(`chrome-extension://${extensionId}/src/panel/panel.html`);
  const jobStartedAt = Date.now();
  await panel.evaluate(async ({ card }) => {
    const current = await chrome.windows.getCurrent();
    await chrome.storage.session.set({ [`job:window:${current.id}`]: [{
      kind: 'capture', tabId: card.tabId, url: card.item.url, title: 'Capture smoke test', format: '녹화',
      frameId: card.item.frameId, expectedDuration: card.item.duration, captureId: card.item.captureId
    }] });
  }, { card });
  await panel.waitForFunction(() => ['완료', '취소됨', '처리 실패', '시작 실패'].includes(document.getElementById('phase').textContent),
    null, { timeout: 120000 });
  const elapsedSeconds = (Date.now() - jobStartedAt) / 1000;
  const result = await panel.evaluate(() => ({
    phase: document.getElementById('phase').textContent,
    detail: document.getElementById('detail').textContent,
    error: document.getElementById('error').textContent,
    log: [...document.querySelectorAll('.work-log-row')].map(row => row.textContent).join('\n')
  }));
  if (result.phase !== '완료') throw new Error(JSON.stringify(result, null, 2));
  if (!result.log.includes('재생 녹화') || !result.log.includes('받음 ')) throw new Error(`Capture progress was not logged:\n${result.log}`);

  if (result.log.includes('해석하지 못해')) throw new Error(`Capture lost an element boundary:\n${result.log}`);
  if (reloadMode && !result.log.includes('다시 시작합니다')) throw new Error(`The self-reload was not detected and recovered:
${result.log}`);
  if (result.log.includes('일반 재생 녹화로 전환')) throw new Error(`Fast capture fell back to realtime:\n${result.log}`);
  // Realtime capture of the 30 s fixture needs at least 30 s; fast capture must finish well before that, merge included.
  if (fastMode && elapsedSeconds >= 20) throw new Error(`Fast capture took ${elapsedSeconds.toFixed(1)}s for a ${DURATION}s video.`);

  const saved = await worker.evaluate(async () => (await chrome.downloads.search({ state: 'complete' }))
    .map(item => item.filename).filter(Boolean));
  if (!saved.length) throw new Error('Chrome did not report a completed download.');
  const outputPath = saved[saved.length - 1];
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration',
    '-of', 'json', outputPath], { encoding: 'utf8' }));
  const kinds = probe.streams.map(stream => `${stream.codec_type}/${stream.codec_name}`);
  const duration = Number(probe.format.duration);
  const hasVideo = probe.streams.some(stream => stream.codec_type === 'video');
  if (mp4Mode && !audioOnlyMode) {
    // Video MP4 output must be a plain MP4 (no moof fragments, keyframe table present) so every player can seek.
    const bytes = readFileSync(outputPath);
    const topLevel = [];
    for (let offset = 0; offset + 8 <= bytes.length;) {
      let size = bytes.readUInt32BE(offset);
      topLevel.push(bytes.toString('latin1', offset + 4, offset + 8));
      if (size === 1) size = Number(bytes.readBigUInt64BE(offset + 8));
      if (!size) break;
      offset += size;
    }
    if (topLevel.includes('moof') || !topLevel.includes('moov') || !bytes.includes(Buffer.from('stss'))) {
      throw new Error(`Output is not a seekable plain MP4: top-level ${topLevel.join(',')}, stss=${bytes.includes(Buffer.from('stss'))}`);
    }
  }
  if (hasVideo === audioOnlyMode || !probe.streams.some(stream => stream.codec_type === 'audio')) {
    throw new Error(`Recorded output has the wrong tracks: ${kinds.join(', ')}`);
  }
  if (Math.abs(duration - DURATION) > 0.5) throw new Error(`Recorded duration ${duration}s differs from ${DURATION}s; duplicates or gaps leaked.`);
  // Video is stream-copied, so every decoded frame must match the source exactly: same count, same order, same pixels.
  const sourceVideo = audioOnlyMode ? [] : decodedFrameHashes(join(fixture, 'video.media'), 'v');
  const outputVideo = audioOnlyMode ? [] : decodedFrameHashes(outputPath, 'v');
  assertSameFrames('video', sourceVideo, outputVideo);
  const sourceAudio = decodedFrameHashes(join(fixture, 'audio.media'), 'a');
  const outputAudio = decodedFrameHashes(outputPath, 'a');
  if (mp4Mode && !audioOnlyMode) {
    // MP4 output re-encodes audio to AAC, so only the decoded sample total can be compared.
    const samples = frames => frames.reduce((sum, frame) => sum + frame.duration, 0);
    const difference = Math.abs(samples(outputAudio) / 48000 - samples(sourceAudio) / 48000);
    if (difference > 0.05) throw new Error(`Audio length differs by ${difference.toFixed(3)}s after AAC conversion.`);
  } else {
    assertSameFrames('audio', sourceAudio, outputAudio);
  }
  const leftovers = await panel.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names = [];
    for await (const [name] of root.entries()) if (name.startsWith('media-catcher-')) names.push(name);
    return names;
  });
  if (leftovers.length) throw new Error(`Temporary OPFS directories remain: ${leftovers.join(', ')}`);
  console.log(`MSE ${fastMode ? 'fast ' : ''}${audioOnlyMode ? 'audio-only ' : ''}playback capture saved ${kinds.join(', ')} (${duration.toFixed(2)}s media in ${elapsedSeconds.toFixed(1)}s); ` +
    `${outputVideo.length}/${sourceVideo.length} video frames identical, audio ${mp4Mode && !audioOnlyMode ? 'length matched after AAC' : `${outputAudio.length}/${sourceAudio.length} frames identical`}.`);
} catch (error) {
  if (!error.skipped) throw error;
  console.log('Skipped: this Chromium build cannot play the requested MSE codecs.');
} finally {
  if (context) await context.close();
  await new Promise(resolveServer => server.close(resolveServer));
  for (const path of [fixture, profile, downloads]) {
    if (!resolve(path).startsWith(resolve(tmpdir()) + '\\')) throw new Error(`Unsafe cleanup path: ${path}`);
    rmSync(path, { recursive: true, force: true });
  }
}
