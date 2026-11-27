/* Sequential job runner: loads the window queue, runs one job at a time, and always cleans up afterwards. */
import { runCaptureJob } from './capture/session.js';
import { endCaptureConnection } from './capture/port.js';
import { recordDiagnostic } from './diagnostics.js';
import { gallery } from './gallery-instance.js';
import { downloadDirect } from './jobs/direct.js';
import { runStreamJob } from './jobs/stream.js';
import { clearStreamRequestRule } from './net/fetch.js';
import { resetPageFetch } from './net/page-fetch.js';
import { $, state } from './state.js';
import { createTemporaryStorage, removeTemporaryStorage } from './storage/opfs.js';
import { progress } from './ui/progress.js';
import { showQueueNotice, refreshQueueNotice } from './ui/queue-view.js';
import { clearWorkLog, updateWorkLog } from './ui/work-log.js';
import { t } from '../shared/i18n/index.js';

function cancel() {
  if (!state.active || !state.abortController || state.abortController.signal.aborted) return;
  state.abortController.abort();
  $('cancel').disabled = true;
  progress(t('panel.phase.canceling'), 0, t('panel.phase.cancelingDetail'));
  state.runningFFmpeg?.terminate();
  if (state.activeDownloadId !== null) chrome.downloads.cancel(state.activeDownloadId).catch(() => {});
}

async function run() {
  if (state.active) return;
  state.active = true;
  gallery.setJobsActive(true);
  clearWorkLog();
  state.diagnosticStartedAt = Date.now();
  state.diagnosticPhase = t('panel.phase.jobPreparing');
  state.diagnosticDetail = t('panel.phase.jobPreparingDetail');
  updateWorkLog(state.diagnosticPhase, state.diagnosticDetail);
  state.abortController = new AbortController();
  $('cancel').disabled = false;
  $('error').textContent = '';
  $('retry').classList.remove('visible');
  let outcome = 'running';
  let outcomeError = null;
  let failureContext = null;
  let temporaryStorage = null;
  const allocateStorage = async () => {
    temporaryStorage = await createTemporaryStorage();
    return temporaryStorage;
  };
  await recordDiagnostic('running');
  state.diagnosticHeartbeat = setInterval(() => recordDiagnostic('running'), 5000);
  try {
    if (state.job.kind === 'direct') {
      await downloadDirect();
      outcome = 'completed';
      return;
    }
    if (state.job.kind === 'capture') {
      await runCaptureJob(allocateStorage);
      outcome = 'completed';
      return;
    }
    await runStreamJob(allocateStorage);
    outcome = 'completed';
  } catch (error) {
    if (state.abortController.signal.aborted) {
      outcome = 'canceled';
      $('error').textContent = '';
      progress(t('panel.phase.canceled'), 0, t('panel.phase.canceledDetail'));
    } else {
      outcome = 'failed';
      outcomeError = error;
      failureContext = { phase: state.diagnosticPhase, detail: state.diagnosticDetail };
      $('error').textContent = error?.message || String(error);
      progress(t('panel.phase.failed'), 0, t('panel.phase.failedDetail'));
    }
    $('retry').classList.add('visible');
  } finally {
    clearInterval(state.diagnosticHeartbeat);
    state.diagnosticHeartbeat = null;
    await recordDiagnostic(outcome, outcomeError, failureContext);
    resetPageFetch();
    await clearStreamRequestRule();
    state.runningFFmpeg?.terminate();
    state.runningFFmpeg = null;
    endCaptureConnection();
    await removeTemporaryStorage(temporaryStorage);
    state.activeDownloadId = null;
    state.abortController = null;
    state.active = false;
    gallery.setJobsActive(false);
    $('cancel').disabled = true;
    queueMicrotask(() => loadJob(true));
  }
}

async function loadJob(quiet = false) {
  if (state.active || state.loadingJob || state.panelWindowId == null) return;
  state.loadingJob = true;
  try {
    const key = `job:window:${state.panelWindowId}`;
    const saved = (await chrome.storage.session.get(key))[key];
    const queue = Array.isArray(saved) ? saved : saved ? [saved] : [];
    const next = queue.shift();
    if (!next) {
      state.job = null;
      showQueueNotice([], null);
      if (!quiet) progress(t('panel.phase.idle'), 0, t('panel.phase.idleDetail'));
      return;
    }
    state.job = next;
    gallery.showView('jobs');
    if (Number.isInteger(state.job.tabId)) state.panelTabId = state.job.tabId;
    if (queue.length) await chrome.storage.session.set({ [key]: queue });
    else await chrome.storage.session.remove(key);
    showQueueNotice(queue, state.job);
    $('title').textContent = state.job.title || t('panel.jobs.untitled');
    $('url').textContent = state.job.url;
    $('format').textContent = state.job.format;
    run();
  } finally {
    state.loadingJob = false;
  }
}

async function checkForQueuedJob(requestedWindowId = null) {
  if (requestedWindowId != null && requestedWindowId !== state.panelWindowId) return;
  if (!state.active && !state.loadingJob) {
    await loadJob(true);
    return;
  }
  await refreshQueueNotice();
}

export { cancel, run, loadJob, checkForQueuedJob };
