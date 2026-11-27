/* Direct file jobs: fetch with the page Referer, reject HTML, stream progress, and save. */
import { directDownloadDetail } from '../format.js';
import { safeUrl } from '../net/safe-url.js';
import { state, throwIfCanceled } from '../state.js';
import { progress } from '../ui/progress.js';
import { outputName, saveBlob } from './save.js';
import { t } from '../../shared/i18n/index.js';

async function readResponseBlob(response) {
  const contentType = String(response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  const declaredLength = Number(response.headers.get('content-length'));
  const totalBytes = Number.isFinite(declaredLength) && declaredLength > 0 ? declaredLength : 0;
  if (!response.body) return response.blob();

  const reader = response.body.getReader();
  const chunks = [];
  let receivedBytes = 0;
  let lastUpdate = 0;
  try {
    while (true) {
      throwIfCanceled();
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      receivedBytes += value.byteLength;
      const now = performance.now();
      if (now - lastUpdate >= 100 || (totalBytes && receivedBytes >= totalBytes)) {
        const percent = totalBytes ? 10 + Math.min(1, receivedBytes / totalBytes) * 80 : 10;
        progress(t('panel.phase.mediaDownload'), percent, directDownloadDetail(receivedBytes, totalBytes));
        lastUpdate = now;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!receivedBytes) throw new Error(t('panel.errors.directEmpty'));
  return new Blob(chunks, { type: contentType });
}

async function downloadDirect() {
  const url = safeUrl(state.job.url);
  const filename = state.job.filename || outputName(String(state.job.format || 'bin').toLowerCase());
  const referrer = state.job.referrer ? safeUrl(state.job.referrer) : '';
  const ruleId = 1000000 + (state.panelTabId % 1000000);
  let ruleAdded = false;
  try {
    if (referrer) {
      const regexFilter = `^${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
      const support = await chrome.declarativeNetRequest.isRegexSupported({ regex: regexFilter });
      if (!support.isSupported) throw new Error(t('panel.errors.ruleFailed', { reason: support.reason || t('panel.errors.unsupportedAddress') }));
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [{
          id: ruleId,
          priority: 1,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: referrer }] },
          condition: { regexFilter, initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] }
        }]
      });
      ruleAdded = true;
    }
    progress(t('panel.phase.mediaDownload'), 10, t('panel.phase.directStart'));
    const response = await fetch(url, { credentials: 'include', redirect: 'follow', signal: state.abortController.signal });
    if (!response.ok) throw new Error(t('panel.errors.serverRejected', { status: response.status, host: new URL(url).hostname }));
    const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
      throw new Error(t('panel.errors.htmlInsteadOfMedia'));
    }
    const blob = await readResponseBlob(response);
    throwIfCanceled();
    progress(t('panel.phase.mediaDownload'), 90, t('panel.phase.directReceived', { size: (blob.size / 1048576).toFixed(1) }));
    await saveBlob(blob, filename);
  } finally {
    if (ruleAdded) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
}

export { downloadDirect };
