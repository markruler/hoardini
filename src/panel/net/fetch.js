/* Manifest, segment, and key fetches: page context first, then the extension origin with the job's Referer. */
import { state, throwIfCanceled } from '../state.js';
import { setRefererRule, clearRefererRule } from './referer.js';
import { fetchFromPage } from './page-fetch.js';
import { safeUrl } from './safe-url.js';
import { t } from '../../shared/i18n/index.js';

const streamRequestDomains = new Set();

async function ensureStreamRequestHeaders(url) {
  if (state.job?.kind !== 'stream' || !state.job.referrer) return;
  const domain = new URL(url).hostname;
  if (streamRequestDomains.has(domain)) return;
  streamRequestDomains.add(domain);
  await setRefererRule(2000000 + (state.panelTabId % 1000000), state.job.referrer, streamRequestDomains);
}

async function fetchFromExtension(address, asText, cache = 'default') {
  await ensureStreamRequestHeaders(address);
  const response = await fetch(address, { credentials: 'include', cache, redirect: 'follow', signal: state.abortController?.signal });
  if (!response.ok) throw new Error(t('panel.errors.serverRejected', { status: response.status, host: new URL(address).hostname }));
  return asText ? response.text() : new Uint8Array(await response.arrayBuffer());
}

async function fetchResource(url, asText = false, { fresh = false } = {}) {
  const address = safeUrl(url);
  if (fresh) {
    const current = await fetchFromPage(address, 'no-cache');
    throwIfCanceled();
    if (current) return asText ? new TextDecoder().decode(current) : current;
    let freshError;
    try { return await fetchFromExtension(address, asText, 'no-cache'); }
    catch (error) { freshError = error; }
    const cachedFallback = await fetchFromPage(address, 'force-cache');
    throwIfCanceled();
    if (cachedFallback) return asText ? new TextDecoder().decode(cachedFallback) : cachedFallback;
    throw freshError;
  }
  const cached = await fetchFromPage(address, 'force-cache');
  throwIfCanceled();
  if (cached) return asText ? new TextDecoder().decode(cached) : cached;
  return fetchFromExtension(address, asText);
}

/** Removes the stream Referer rule installed for this job, if any. */
async function clearStreamRequestRule() {
  if (!streamRequestDomains.size) return;
  await clearRefererRule(2000000 + (state.panelTabId % 1000000)).catch(() => {});
  streamRequestDomains.clear();
}

export { fetchResource, clearStreamRequestRule };
