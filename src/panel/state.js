/* Side-panel state shared by the job runner, the job types, and the UI; one panel instance owns it per window. */
const $ = id => document.getElementById(id);
const SAFE_LIMIT_BYTES = 1024 * 1024 * 1024;

const state = {
  job: null,
  active: false,
  loadingJob: false,
  panelTabId: null,
  panelWindowId: null,
  abortController: null,
  runningFFmpeg: null,
  activeDownloadId: null,
  captureConnection: null,
  sizeLimitEnabled: true,
  diagnosticPhase: '대기 중',
  diagnosticDetail: '',
  diagnosticStartedAt: 0,
  diagnosticHeartbeat: null,
};

function throwIfCanceled() {
  if (state.abortController?.signal.aborted) throw new DOMException('Download canceled', 'AbortError');
}

export { $, SAFE_LIMIT_BYTES, state, throwIfCanceled };
