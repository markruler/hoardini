/* Stream jobs: download every segment into OPFS, then merge the tracks into one file. */
import * as StreamParser from '../../shared/stream-parser.js';
import { segmentDownloadDetail } from '../format.js';
import { fetchResource } from '../net/fetch.js';
import { SAFE_LIMIT_BYTES, state, throwIfCanceled } from '../state.js';
import { progress } from '../ui/progress.js';
import { getTracks, decryptHlsSegment } from './hls.js';
import { mergeAndSave } from './merge.js';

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
      if (state.sizeLimitEnabled && stats.downloadedBytes + bytes.length > SAFE_LIMIT_BYTES) {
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

/** Runs an HLS/DASH job; `allocateStorage` creates the OPFS directory that the runner removes afterwards. */
async function runStreamJob(allocateStorage) {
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
  const temporaryStorage = await allocateStorage();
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
}

export { runStreamJob };
