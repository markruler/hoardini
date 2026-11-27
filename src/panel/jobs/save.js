/* Saves finished files under Hoardini/ with chrome.downloads and waits for Chrome's terminal state. */
import { formatElapsedTime } from '../format.js';
import { state, throwIfCanceled } from '../state.js';
import { progress } from '../ui/progress.js';

function outputName(format) {
  const title = String(state.job.title || 'media').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'media';
  return `${title}.${format}`;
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
    state.activeDownloadId = id;
    if (state.abortController.signal.aborted) await chrome.downloads.cancel(id).catch(() => {});
    throwIfCanceled();
    progress('파일 저장', 98, '다운로드가 완료될 때까지 기다리는 중입니다.');
    await awaitDownload(id, state.abortController.signal);
    progress('완료', 100, `다운로드 폴더의 ${DOWNLOAD_FOLDER} 폴더에 저장했습니다. · 총 소요시간 ${formatElapsedTime(Date.now() - state.diagnosticStartedAt)}`);
  } finally { URL.revokeObjectURL(blobUrl); }
}

export { outputName, awaitDownload, saveBlob };
