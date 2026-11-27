/* Saves finished files under Hoardini/ with chrome.downloads and waits for Chrome's terminal state. */
import { formatElapsedTime } from '../format.js';
import { state, throwIfCanceled } from '../state.js';
import { progress } from '../ui/progress.js';
import { t } from '../../shared/i18n/index.js';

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

const KNOWN_DOWNLOAD_ERRORS = [
  'SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_UNREACHABLE', 'NETWORK_TIMEOUT',
  'NETWORK_DISCONNECTED', 'FILE_ACCESS_DENIED', 'FILE_NO_SPACE', 'USER_CANCELED',
];

function downloadErrorMessage(code) {
  if (KNOWN_DOWNLOAD_ERRORS.includes(code)) return t(`panel.download.${code}`);
  return code ? t('panel.download.interruptedCode', { code }) : t('panel.download.interrupted');
}

const DOWNLOAD_FOLDER = 'Hoardini';

/** Saves a finished job file under the Hoardini folder of the download directory, like gallery and photo saves. */
async function saveBlob(blob, filename) {
  throwIfCanceled();
  progress(t('panel.phase.saving'), 96, t('panel.phase.savingStart'));
  const blobUrl = URL.createObjectURL(blob);
  const target = `${DOWNLOAD_FOLDER}/${String(filename).replace(/^[\\/]+/, '')}`;
  try {
    const id = await chrome.downloads.download({ url: blobUrl, filename: target, conflictAction: 'uniquify', saveAs: false });
    state.activeDownloadId = id;
    if (state.abortController.signal.aborted) await chrome.downloads.cancel(id).catch(() => {});
    throwIfCanceled();
    progress(t('panel.phase.saving'), 98, t('panel.phase.savingWait'));
    await awaitDownload(id, state.abortController.signal);
    progress(t('panel.phase.done'), 100, t('panel.phase.doneDetail', {
      folder: DOWNLOAD_FOLDER,
      elapsed: formatElapsedTime(Date.now() - state.diagnosticStartedAt),
    }));
  } finally { URL.revokeObjectURL(blobUrl); }
}

export { outputName, awaitDownload, saveBlob };
