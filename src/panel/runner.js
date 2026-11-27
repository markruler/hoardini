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

function cancel() {
  if (!state.active || !state.abortController || state.abortController.signal.aborted) return;
  state.abortController.abort();
  $('cancel').disabled = true;
  progress('취소 중', 0, '진행 중인 요청과 변환 작업을 중단하고 있습니다.');
  state.runningFFmpeg?.terminate();
  if (state.activeDownloadId !== null) chrome.downloads.cancel(state.activeDownloadId).catch(() => {});
}

async function run() {
  if (state.active) return;
  state.active = true;
  gallery.setJobsActive(true);
  clearWorkLog();
  state.diagnosticStartedAt = Date.now();
  state.diagnosticPhase = '작업 준비';
  state.diagnosticDetail = '다운로드 작업을 시작하고 있습니다.';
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
      progress('취소됨', 0, '다운로드와 변환을 취소했습니다.');
    } else {
      outcome = 'failed';
      outcomeError = error;
      failureContext = { phase: state.diagnosticPhase, detail: state.diagnosticDetail };
      $('error').textContent = error?.message || String(error);
      progress('처리 실패', 0, '오류 내용을 확인한 뒤 다시 시도할 수 있습니다.');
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
      if (!quiet) progress('대기 중', 0, '팝업에서 미디어 항목의 다운로드 버튼을 누르세요.');
      return;
    }
    state.job = next;
    gallery.showView('jobs');
    if (Number.isInteger(state.job.tabId)) state.panelTabId = state.job.tabId;
    if (queue.length) await chrome.storage.session.set({ [key]: queue });
    else await chrome.storage.session.remove(key);
    showQueueNotice(queue, state.job);
    $('title').textContent = state.job.title || '제목 없는 미디어';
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
