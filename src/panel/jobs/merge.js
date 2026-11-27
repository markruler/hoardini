/* FFmpeg merge through WORKERFS input and the OPFS output device, plus MP4 track validation. */
import { StreamingFFmpeg as FFmpeg } from '../../ffmpeg/client.js';
import * as StreamParser from '../../shared/stream-parser.js';
import { state, throwIfCanceled } from '../state.js';
import { progress } from '../ui/progress.js';
import { updateWorkLog } from '../ui/work-log.js';
import { outputName, saveBlob } from './save.js';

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
  state.runningFFmpeg = ffmpeg;
  ffmpeg.on('progress', ({ progress: ratio }) => {
    if (!state.abortController.signal.aborted && Number.isFinite(ratio)) progress('파일 합치는 중', 76 + Math.max(0, Math.min(1, ratio)) * 18, '영상과 음성을 하나의 파일로 만들고 있습니다.', 'merge-progress');
  });
  await ffmpeg.load({
    classWorkerURL: chrome.runtime.getURL('generated/ffmpeg-worker.js'),
    coreURL: chrome.runtime.getURL('generated/ffmpeg-core.js'),
    wasmURL: chrome.runtime.getURL('generated/ffmpeg-core.wasm')
  }, { signal: state.abortController.signal });
  const outputFormat = input.every(item => item.track.container === 'webm') ? 'webm' : 'mp4';
  const args = [];
  await ffmpeg.createDir('/input', { signal: state.abortController.signal });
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
    signal: state.abortController.signal,
    onProgress: size => updateWorkLog('파일 합치는 중',
      `${(size / 1048576).toFixed(1)}MB 출력 중 · 임시 디스크에 바로 기록하고 있습니다.`, 'merge-output')
  });
  if (code !== 0) throw new Error('세그먼트를 합치지 못했습니다. 코덱 또는 세그먼트 형식이 지원되지 않을 수 있습니다.');
  const outputHandle = await temporaryStorage.directory.getFileHandle(outputFileName);
  const outputBlob = await outputHandle.getFile();
  await validateOutputFile(outputBlob, outputFormat, { audioOnly });
  ffmpeg.terminate();
  state.runningFFmpeg = null;
  await saveBlob(outputBlob, outputName(audioOnly && outputFormat === 'mp4' ? 'm4a' : outputFormat));
}

export { mergeAndSave };
