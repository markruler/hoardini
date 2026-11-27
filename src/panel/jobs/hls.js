/* HLS/DASH track selection: master playlists, separate audio groups, grouped candidates, and AES-128 keys. */
import * as MediaUtils from '../../shared/media-utils.js';
import * as StreamParser from '../../shared/stream-parser.js';
import { fetchResource } from '../net/fetch.js';
import { safeUrl } from '../net/safe-url.js';
import { state, throwIfCanceled } from '../state.js';

async function resolveHlsMedia(url) {
  let current = safeUrl(url);
  let audioUrl = null;
  let selectedVariant = null;
  for (let depth = 0; depth < 3; depth++) {
    const playlist = StreamParser.parseHls(await fetchResource(current, true, { fresh: true }), current, {
      allowMissingEndList: MediaUtils.isCompletedClipHls(current, state.job.referrer)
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
  for (const related of state.job.relatedManifests || []) {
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
  for (const candidateUrl of [...new Set([url, ...(state.job.candidateManifests || [])])]) {
    try { resolved = await resolveHlsMedia(candidateUrl); break; }
    catch (error) { firstError ||= error; }
  }
  if (!resolved) throw firstError || new Error('HLS 재생목록을 읽지 못했습니다.');
  let { url: current, playlist, audioUrl } = resolved;
  if (!audioUrl) {
    for (const related of state.job.relatedManifests || []) {
      try {
        const candidate = StreamParser.parseHls(await fetchResource(related, true, { fresh: true }), related, {
          allowMissingEndList: MediaUtils.isCompletedClipHls(related, state.job.referrer)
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
  for (const candidateUrl of state.job.candidateManifests || []) {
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
  const manifest = safeUrl(state.job.url);
  if (state.job.format === 'HLS') return hlsTracks(manifest);
  if (state.job.format === 'DASH') return StreamParser.parseDash(await fetchResource(manifest, true, { fresh: true }), manifest);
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

export { getTracks, decryptHlsSegment };
