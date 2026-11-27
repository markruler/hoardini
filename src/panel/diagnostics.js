/* Persistent job diagnostics (diagnostic:last) without signed URLs or tokens. */
import { state } from './state.js';
import { t } from '../shared/i18n/index.js';

const DIAGNOSTIC_KEY = 'diagnostic:last';
let diagnosticWrites = Promise.resolve();

function diagnosticMemory() {
  const memory = performance.memory;
  if (!memory) return null;
  return {
    usedBytes: memory.usedJSHeapSize,
    totalBytes: memory.totalJSHeapSize,
    limitBytes: memory.jsHeapSizeLimit
  };
}

function diagnosticJob() {
  if (!state.job) return null;
  let host = '';
  try { host = new URL(state.job.url).hostname; } catch { /* Keep signed URLs out of diagnostics. */ }
  return { kind: state.job.kind, format: state.job.format, host, frameId: state.job.frameId };
}

function serializeError(error) {
  if (!error) return null;
  return {
    name: error.name || 'Error',
    message: error.message || String(error),
    stack: String(error.stack || '').slice(0, 4000)
  };
}

function recordDiagnostic(status, error, context = null) {
  const record = {
    version: chrome.runtime.getManifest?.().version || t('panel.errors.unknown'),
    status,
    phase: context?.phase || state.diagnosticPhase,
    detail: context?.detail || state.diagnosticDetail,
    startedAt: state.diagnosticStartedAt,
    updatedAt: Date.now(),
    job: diagnosticJob(),
    memory: diagnosticMemory(),
    error: serializeError(error),
    userAgent: navigator.userAgent
  };
  diagnosticWrites = diagnosticWrites.catch(() => {}).then(() => chrome.storage.local.set({ [DIAGNOSTIC_KEY]: record }));
  return diagnosticWrites.catch(() => {});
}

export { recordDiagnostic };
