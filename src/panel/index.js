/* Side-panel entry: restores settings, binds the controls, and starts watching this window's job queue. */
import { recordDiagnostic } from './diagnostics.js';
import { gallery } from './gallery-instance.js';
import { cancel, run, loadJob, checkForQueuedJob } from './runner.js';
import { $, state } from './state.js';
import { progress } from './ui/progress.js';
import { showQueueNotice } from './ui/queue-view.js';
import { loadSizeLimitSetting, changeSizeLimitSetting } from './ui/size-limit.js';
import { copyWorkLog } from './ui/work-log.js';

async function init() {
  await loadSizeLimitSetting();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.panelTabId = tab?.id;
  state.panelWindowId = tab?.windowId;
  if (state.panelTabId == null || state.panelWindowId == null) throw new Error('현재 창과 탭을 찾을 수 없습니다.');
  await loadJob();
  await gallery.start();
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

$('retry').addEventListener('click', run);
$('cancel').addEventListener('click', cancel);
$('captureRealtime').addEventListener('click', () => {
  if (!state.captureConnection) return;
  $('captureRealtime').classList.remove('visible');
  state.captureConnection.realtime();
});
$('finishCapture').addEventListener('click', () => {
  if (!state.captureConnection) return;
  $('finishCapture').disabled = true;
  state.captureConnection.finish();
});
$('copyTitle').addEventListener('click', () => copyValue('title', 'copyTitle'));
$('copyUrl').addEventListener('click', () => copyValue('url', 'copyUrl'));
$('copyLog').addEventListener('click', copyWorkLog);
$('sizeLimitEnabled').addEventListener('change', changeSizeLimitSetting);
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'START_STREAM' && Number.isInteger(message.windowId)) checkForQueuedJob(message.windowId).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  const key = `job:window:${state.panelWindowId}`;
  if (areaName !== 'session' || state.panelWindowId == null || !changes[key]?.newValue) return;
  const saved = changes[key].newValue;
  const queue = Array.isArray(saved) ? saved : [saved];
  if (state.active || state.loadingJob) showQueueNotice(queue);
  else loadJob(true);
});
chrome.tabs.onActivated?.addListener(activeInfo => {
  if (!state.active && activeInfo.windowId === state.panelWindowId) checkForQueuedJob().catch(() => {});
});
setInterval(() => checkForQueuedJob().catch(() => {}), 1000);
window.addEventListener('error', event => { if (state.active) recordDiagnostic('failed', event.error || new Error(event.message)); });
window.addEventListener('unhandledrejection', event => { if (state.active) recordDiagnostic('failed', event.reason); });
init().catch(error => { $('error').textContent = error.message || String(error); progress('시작 실패', 0, '팝업에서 다시 시도하세요.'); });
