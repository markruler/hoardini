/* Side-panel entry: restores settings, binds the controls, and starts watching this window's job queue. */
import './i18n.js';
import { t } from '../shared/i18n/index.js';
import { applyTranslations, bindLanguagePicker } from '../shared/i18n/dom.js';
import { loadLanguage, watchLanguage } from '../shared/i18n/settings.js';
import { recordDiagnostic } from './diagnostics.js';
import { gallery } from './gallery-instance.js';
import { cancel, run, loadJob, checkForQueuedJob } from './runner.js';
import { $, state } from './state.js';
import { progress } from './ui/progress.js';
import { showQueueNotice, refreshQueueNotice } from './ui/queue-view.js';
import { loadSizeLimitSetting, changeSizeLimitSetting } from './ui/size-limit.js';
import { copyWorkLog } from './ui/work-log.js';

/** Shows the placeholder title and progress text while no job is loaded. */
function renderIdleTexts() {
  if (state.job) return;
  $('title').textContent = t('panel.jobs.titlePlaceholder');
  if (state.active) return;
  $('phase').textContent = t('panel.phase.preparing');
  $('detail').textContent = t('panel.phase.preparingDetail');
}

/** Re-renders language-dependent text after the user picks another language. */
function refreshLanguage() {
  applyTranslations();
  if (!state.job) {
    $('title').textContent = t('panel.jobs.titlePlaceholder');
    if (!state.active) {
      $('phase').textContent = t('panel.phase.idle');
      $('detail').textContent = t('panel.phase.idleDetail');
    }
  }
  refreshQueueNotice().catch(() => {});
  gallery.refreshLanguage();
}

async function init() {
  const languageSetting = await loadLanguage();
  applyTranslations();
  renderIdleTexts();
  const picker = bindLanguagePicker($('languageSelect'), languageSetting);
  watchLanguage(setting => {
    picker.render(setting);
    refreshLanguage();
  });
  await loadSizeLimitSetting();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.panelTabId = tab?.id;
  state.panelWindowId = tab?.windowId;
  if (state.panelTabId == null || state.panelWindowId == null) throw new Error(t('panel.errors.noWindow'));
  await loadJob();
  await gallery.start();
}

async function copyValue(sourceId, buttonId) {
  const value = $(sourceId).textContent;
  if (!value) return;
  const button = $(buttonId);
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = t('panel.copy.copied');
    setTimeout(() => { button.textContent = t('panel.copy.copy'); }, 1200);
  } catch (error) {
    $('error').textContent = t('panel.copy.failed', { error: error.message || error });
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
init().catch(error => { $('error').textContent = error.message || String(error); progress(t('panel.phase.startFailed'), 0, t('panel.phase.startFailedDetail')); });
