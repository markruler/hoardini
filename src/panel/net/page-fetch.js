/* Page-context fetches through the content script's MEDIA_PAGE_FETCH port (page cookies and cache). */
import { SAFE_LIMIT_BYTES, state } from '../state.js';
import { t } from '../../shared/i18n/index.js';

let pagePort = null;
let pagePortFailed = false;
let pendingPageFetch = null;
let pageRequestId = 0;
const pageBlockedOrigins = new Set();

function finishPageFetch(bytes, error) {
  const pending = pendingPageFetch;
  if (!pending) return;
  pendingPageFetch = null;
  state.abortController?.signal.removeEventListener('abort', pending.cancel);
  if (error) pending.reject(error);
  else pending.resolve(bytes);
}

function connectPagePort() {
  if (pagePortFailed || state.panelTabId == null) return null;
  if (pagePort) return pagePort;
  try {
    const port = chrome.tabs.connect(state.panelTabId, {
      name: 'MEDIA_PAGE_FETCH',
      frameId: Number.isInteger(state.job?.frameId) && state.job.frameId >= 0 ? state.job.frameId : 0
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
          if (state.sizeLimitEnabled && pending.size > SAFE_LIMIT_BYTES) {
            port.postMessage({ type: 'CANCEL', id: pending.id });
            finishPageFetch(null, new Error(t('panel.errors.sizeLimit')));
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
    state.abortController?.signal.addEventListener('abort', cancel, { once: true });
    try { port.postMessage({ type: 'FETCH', id, url, cache }); }
    catch { pagePortFailed = true; finishPageFetch(null); }
  });
}

/** Disconnects the page port and forgets per-job page fetch state. */
function resetPageFetch() {
  const finishedPagePort = pagePort;
  pagePort = null;
  try { finishedPagePort?.disconnect(); } catch { /* The media page was closed. */ }
  pagePortFailed = false;
  pendingPageFetch = null;
  pageBlockedOrigins.clear();
}

export { fetchFromPage, resetPageFetch };
