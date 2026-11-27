/* Arming the page for capture, waiting for its MEDIA_MSE_CAPTURE port, and disarming it afterwards. */
import { $, state } from '../state.js';
import { CAPTURE_ARM_KEY, CAPTURE_CONNECT_TIMEOUT_MS, CAPTURE_PORT_NAME } from './constants.js';
import { t } from '../../shared/i18n/index.js';

function endCaptureConnection() {
  const connection = state.captureConnection;
  state.captureConnection = null;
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
      reject(new Error(t('capture.port.timeout')));
    }, timeoutMs);
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Download canceled', 'AbortError'));
    };
    const onConnect = port => {
      if (port.name !== CAPTURE_PORT_NAME || port.sender?.tab?.id !== state.panelTabId) return;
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
      state.abortController?.signal.removeEventListener('abort', onAbort);
    };
    chrome.runtime.onConnect.addListener(onConnect);
    state.abortController.signal.addEventListener('abort', onAbort, { once: true });
  });
  return { promise, cancel: () => cleanup() };
}

async function armCapture(token) {
  const frameId = Number.isInteger(state.job.frameId) && state.job.frameId >= 0 ? state.job.frameId : 0;
  const value = JSON.stringify({ token, expectedDuration: Number(state.job.expectedDuration) || 0, mode: 'fast', createdAt: Date.now() });
  try {
    await chrome.scripting.executeScript({
      target: { tabId: state.panelTabId, frameIds: [frameId] },
      func: (key, data) => { sessionStorage.setItem(key, data); },
      args: [CAPTURE_ARM_KEY, value]
    });
    await chrome.tabs.reload(state.panelTabId);
  } catch (error) {
    throw new Error(t('capture.port.armFailed', { error: error.message || error }), { cause: error });
  }
}

/** Removes the capture flag from the page so a later reload by the user does not start copying again. */
async function disarmCapture() {
  const frameId = Number.isInteger(state.job?.frameId) && state.job.frameId >= 0 ? state.job.frameId : 0;
  await chrome.scripting.executeScript({
    target: { tabId: state.panelTabId, frameIds: [frameId] },
    func: key => { sessionStorage.removeItem(key); },
    args: [CAPTURE_ARM_KEY]
  }).catch(() => {});
}

export { endCaptureConnection, waitForCapturePort, armCapture, disarmCapture };
