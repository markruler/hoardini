/* Side-panel image gallery: scans the requested tab, filters and selects images, and saves them as files or one ZIP. */
import * as MediaUtils from '../shared/media-utils.js';
import * as ImageScan from '../shared/image-scan.js';
import { createZipWriter } from '../shared/zip-writer.js';
import { t } from '../shared/i18n/index.js';

const GALLERY_RULE_BASE = 3000000;
const GALLERY_CONCURRENCY = 4;
const SMALL_IMAGE_EDGE = 32;

function formatBytes(bytes) {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)}GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)}MB`;
  return `${Math.max(0, bytes / 1024).toFixed(1)}KB`;
}

function typeLabel(type) {
  return type === 'other' ? t('gallery.filter.other') : type.toUpperCase();
}

function describeError(error) {
  if (error?.name === 'QuotaExceededError') return t('panel.errors.diskFull');
  return error?.message || String(error);
}

/** Creates the gallery controller; `deps` supplies the panel's shared storage, download, and header helpers. */
export function createGallery(deps) {
  const {
    $, getWindowId, createTemporaryStorage, removeTemporaryStorage, awaitDownload,
    setRefererRule, clearRefererRule, isSizeLimitEnabled, safeLimitBytes
  } = deps;
  const state = { request: null, items: [], hiddenTypes: new Set(), lastIndex: -1, busy: null, scanning: false, jobsActive: false };

  const requestKey = () => `gallery:window:${getWindowId()}`;
  const setStatus = text => { $('galleryStatus').textContent = text; };

  function showView(view) {
    for (const tab of document.querySelectorAll('.panel-tab')) {
      const active = tab.dataset.view === view;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    $('jobsView').classList.toggle('active', view === 'jobs');
    $('galleryView').classList.toggle('active', view === 'gallery');
    updateBadges();
  }

  function currentView() {
    return $('galleryView').classList.contains('active') ? 'gallery' : 'jobs';
  }

  function updateBadges() {
    const galleryBadge = $('galleryBadge');
    galleryBadge.textContent = state.items.length ? String(state.items.length) : '';
    galleryBadge.classList.toggle('visible', Boolean(state.items.length) && currentView() !== 'gallery');
    const jobsBadge = $('jobsBadge');
    jobsBadge.textContent = t('gallery.badge.running');
    jobsBadge.classList.toggle('visible', state.jobsActive && currentView() !== 'jobs');
  }

  function isVisible(item) {
    if (state.hiddenTypes.has(item.type)) return false;
    const known = item.width > 0 && item.height > 0;
    if (!known) return true;
    const longest = Math.max(item.width, item.height);
    if ($('galleryHideSmall').checked && longest < SMALL_IMAGE_EDGE) return false;
    const minimum = Number($('galleryMinSize').value) || 0;
    return longest >= minimum;
  }

  function visibleItems() {
    return state.items.filter(isVisible);
  }

  function selectedItems() {
    return state.items.filter(item => item.selected && isVisible(item));
  }

  function updateCounts() {
    const visible = visibleItems().length;
    const selected = selectedItems().length;
    $('galleryCount').textContent = state.items.length ? t('gallery.count.summary', { visible, total: state.items.length }) : '';
    $('gallerySelection').textContent = state.items.length ? t('gallery.count.selected', { count: selected }) : '';
    $('galleryEmpty').classList.toggle('visible', !visible);
    $('gallerySave').disabled = !selected || Boolean(state.busy);
    $('galleryZip').disabled = !selected || Boolean(state.busy);
    $('galleryCancel').disabled = !state.busy;
    $('galleryRescan').disabled = Boolean(state.busy) || state.scanning;
    updateBadges();
  }

  function applyVisibility(item) {
    item.card?.classList.toggle('hidden', !isVisible(item));
  }

  function updateMeta(item) {
    const [size, type] = item.meta.children;
    size.textContent = item.width && item.height ? `${item.width}×${item.height}` : t('gallery.item.sizePending');
    type.textContent = typeLabel(item.type);
  }

  function markResult(item, error) {
    item.card?.classList.toggle('failed', Boolean(error));
    if (item.card) item.card.title = error ? t('gallery.item.saveFailed', { error: describeError(error), label: item.label }) : item.label;
  }

  function toggleSelection(item, selected) {
    item.selected = selected;
    item.card.classList.toggle('selected', selected);
  }

  function onCardClick(index, shiftKey) {
    const item = state.items[index];
    const target = !item.selected;
    if (shiftKey && state.lastIndex >= 0) {
      const [start, end] = [Math.min(state.lastIndex, index), Math.max(state.lastIndex, index)];
      for (let position = start; position <= end; position++) {
        if (isVisible(state.items[position])) toggleSelection(state.items[position], target);
      }
    } else {
      toggleSelection(item, target);
    }
    state.lastIndex = index;
    updateCounts();
  }

  function createCard(item) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'gallery-item';
    card.title = item.label;
    const mark = document.createElement('span');
    mark.className = 'gallery-check-mark';
    mark.textContent = '✓';
    const thumb = document.createElement('div');
    thumb.className = 'gallery-thumb';
    const image = document.createElement('img');
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.alt = item.alt || '';
    image.addEventListener('load', () => {
      item.width = Math.max(item.width, image.naturalWidth);
      item.height = Math.max(item.height, image.naturalHeight);
      updateMeta(item);
      applyVisibility(item);
      updateCounts();
    }, { once: true });
    image.addEventListener('error', () => {
      image.remove();
      thumb.textContent = '🖼';
    }, { once: true });
    image.src = item.url;
    thumb.append(image);
    const meta = document.createElement('div');
    meta.className = 'gallery-meta';
    meta.append(document.createElement('span'), document.createElement('span'));
    card.append(mark, thumb, meta);
    card.addEventListener('click', event => onCardClick(item.index, event.shiftKey));
    item.card = card;
    item.meta = meta;
    updateMeta(item);
    applyVisibility(item);
    return card;
  }

  function renderTypeFilters() {
    const counts = new Map();
    for (const item of state.items) counts.set(item.type, (counts.get(item.type) || 0) + 1);
    const labels = [...counts.entries()].sort((left, right) => right[1] - left[1]).map(([type, count]) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !state.hiddenTypes.has(type);
      input.addEventListener('change', () => {
        if (input.checked) state.hiddenTypes.delete(type);
        else state.hiddenTypes.add(type);
        refreshVisibility();
      });
      const text = document.createElement('span');
      text.textContent = `${typeLabel(type)} ${count}`;
      label.append(input, text);
      return label;
    });
    $('galleryTypes').replaceChildren(...labels);
  }

  function render() {
    renderTypeFilters();
    $('galleryGrid').replaceChildren(...state.items.map(createCard));
    state.lastIndex = -1;
    updateCounts();
  }

  function refreshVisibility() {
    for (const item of state.items) applyVisibility(item);
    updateCounts();
  }

  async function scan() {
    if (!state.request || state.scanning || state.busy) return;
    state.scanning = true;
    updateCounts();
    setStatus(t('gallery.status.scanning'));
    try {
      const target = { tabId: state.request.tabId, allFrames: true };
      await chrome.scripting.executeScript({ target, files: ['generated/image-scan.js'] });
      const results = await chrome.scripting.executeScript({
        target,
        func: () => globalThis.HoardiniImageScan?.scanDocument(document, window) || null
      });
      const found = [];
      let frames = 0;
      for (const entry of results || []) {
        if (!Array.isArray(entry?.result?.items)) continue;
        frames++;
        found.push(...entry.result.items);
      }
      const merged = ImageScan.dedupe(found).slice(0, ImageScan.MAX_ITEMS);
      state.items = merged.map((item, index) => ({
        ...item,
        index,
        type: ImageScan.imageType(item.url),
        label: /^data:/i.test(item.url) ? ImageScan.suggestName(item, index) : item.url,
        selected: false
      }));
      render();
      setStatus(merged.length
        ? t('gallery.status.found', { frames, count: merged.length })
        : t('gallery.status.none'));
    } catch (error) {
      state.items = [];
      render();
      setStatus(t('gallery.status.unreadable', { error: describeError(error) }));
    } finally {
      state.scanning = false;
      updateCounts();
    }
  }

  async function checkRequest() {
    if (getWindowId() == null) return;
    const key = requestKey();
    const saved = (await chrome.storage.session.get(key))[key];
    if (!saved?.requestedAt || saved.requestedAt === state.request?.requestedAt) return;
    state.request = saved;
    state.hiddenTypes.clear();
    $('galleryPage').textContent = saved.title || saved.pageUrl || '';
    showView('gallery');
    await scan();
  }

  /** Scans the window's active tab when the gallery tab is opened directly, without a popup request. */
  async function scanActiveTab() {
    const windowId = getWindowId();
    if (windowId == null || state.busy || state.scanning) return;
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (!Number.isInteger(tab?.id)) return;
    if (state.request?.tabId === tab.id && state.items.length) return;
    if (!/^https?:\/\//i.test(tab.url || '')) {
      setStatus(t('gallery.status.notWebPage'));
      return;
    }
    state.request = { tabId: tab.id, title: tab.title || '', pageUrl: tab.url, requestedAt: Date.now() };
    state.hiddenTypes.clear();
    $('galleryPage').textContent = tab.title || tab.url;
    await scan();
  }

  async function fetchImage(item, signal) {
    const response = await fetch(item.url, { credentials: 'include', signal });
    if (!response.ok) throw new Error(t('gallery.errors.httpStatus', { status: response.status }));
    const mime = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (mime === 'text/html' || mime === 'application/xhtml+xml') throw new Error(t('gallery.errors.html'));
    const blob = await response.blob();
    if (!blob.size) throw new Error(t('gallery.errors.emptyFile'));
    return { blob, mime };
  }

  async function runPool(items, worker, signal) {
    let next = 0;
    const runners = Array.from({ length: Math.min(GALLERY_CONCURRENCY, items.length) }, async () => {
      while (next < items.length && !signal.aborted) await worker(items[next++]);
    });
    await Promise.all(runners);
    if (signal.aborted) throw new DOMException('Download canceled', 'AbortError');
  }

  function folderName() {
    return MediaUtils.cleanName(state.request?.title || 'images', 'images');
  }

  function fileNameFor(item, mime) {
    return ImageScan.suggestName(item, item.index, mime);
  }

  async function prepareHeaders(items) {
    const referrer = state.request?.pageUrl || '';
    if (!/^https?:\/\//i.test(referrer)) return null;
    const domains = [...new Set(items.filter(item => /^https?:/i.test(item.url)).map(item => new URL(item.url).hostname))];
    if (!domains.length) return null;
    const ruleId = GALLERY_RULE_BASE + (getWindowId() % 1000000);
    await setRefererRule(ruleId, referrer, domains);
    return ruleId;
  }

  function reportProgress(progress, total) {
    const failed = progress.failed ? t('gallery.status.progressFailed', { failed: progress.failed }) : '';
    setStatus(`${t('gallery.status.progress', { done: progress.done, total, bytes: formatBytes(progress.bytes) })}${failed}`);
  }

  async function saveFiles(items, signal) {
    const progress = { done: 0, failed: 0, bytes: 0 };
    const folder = folderName();
    await runPool(items, async item => {
      try {
        const { blob, mime } = await fetchImage(item, signal);
        const url = URL.createObjectURL(blob);
        try {
          const id = await chrome.downloads.download({ url, filename: `Hoardini/${folder}/${fileNameFor(item, mime)}`, conflictAction: 'uniquify', saveAs: false });
          await awaitDownload(id, signal);
        } finally { URL.revokeObjectURL(url); }
        progress.bytes += blob.size;
        markResult(item, null);
      } catch (error) {
        if (signal.aborted) throw error;
        progress.failed++;
        markResult(item, error);
      }
      progress.done++;
      reportProgress(progress, items.length);
    }, signal);
    return progress;
  }

  async function saveZip(items, signal) {
    const progress = { done: 0, failed: 0, bytes: 0 };
    const storage = await createTemporaryStorage(`media-catcher-gallery-${getWindowId()}-`);
    try {
      const handle = await storage.directory.getFileHandle('images.zip', { create: true });
      const writable = await handle.createWritable();
      const writer = createZipWriter(chunk => writable.write(chunk));
      let writeChain = Promise.resolve();
      try {
        await runPool(items, async item => {
          let fetched;
          try { fetched = await fetchImage(item, signal); }
          catch (error) {
            if (signal.aborted) throw error;
            progress.failed++;
            progress.done++;
            markResult(item, error);
            reportProgress(progress, items.length);
            return;
          }
          const data = new Uint8Array(await fetched.blob.arrayBuffer());
          progress.bytes += data.length;
          if (isSizeLimitEnabled() && progress.bytes > safeLimitBytes) {
            throw new Error(t('gallery.errors.zipLimit'));
          }
          writeChain = writeChain.then(() => writer.addFile(fileNameFor(item, fetched.mime), data));
          await writeChain;
          markResult(item, null);
          progress.done++;
          reportProgress(progress, items.length);
        }, signal);
        if (!writer.count) throw new Error(t('gallery.errors.zipEmpty'));
        await writer.finish();
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
      const url = URL.createObjectURL(await handle.getFile());
      try {
        setStatus(t('gallery.status.zipSaving'));
        const id = await chrome.downloads.download({ url, filename: `Hoardini/${folderName()}.zip`, conflictAction: 'uniquify', saveAs: false });
        await awaitDownload(id, signal);
      } finally { URL.revokeObjectURL(url); }
      return progress;
    } finally {
      await removeTemporaryStorage(storage);
    }
  }

  async function save(mode) {
    const items = selectedItems();
    if (!items.length || state.busy) return;
    const controller = new AbortController();
    state.busy = controller;
    updateCounts();
    let ruleId = null;
    try {
      ruleId = await prepareHeaders(items);
      setStatus(t(mode === 'zip' ? 'gallery.status.zipping' : 'gallery.status.saving', { count: items.length }));
      const result = mode === 'zip' ? await saveZip(items, controller.signal) : await saveFiles(items, controller.signal);
      const saved = result.done - result.failed;
      const summary = t(mode === 'zip' ? 'gallery.status.savedZip' : 'gallery.status.saved', { saved, bytes: formatBytes(result.bytes) });
      setStatus(`${summary}${result.failed ? t('gallery.status.savedFailed', { failed: result.failed }) : ''}`);
    } catch (error) {
      setStatus(controller.signal.aborted ? t('gallery.status.canceled') : t('gallery.status.saveFailed', { error: describeError(error) }));
    } finally {
      if (ruleId !== null) await clearRefererRule(ruleId).catch(() => {});
      state.busy = null;
      updateCounts();
    }
  }

  function start() {
    for (const tab of document.querySelectorAll('.panel-tab')) {
      tab.addEventListener('click', () => {
        showView(tab.dataset.view);
        if (tab.dataset.view === 'gallery') scanActiveTab().catch(error => setStatus(t('gallery.status.notFound', { error: describeError(error) })));
      });
    }
    $('galleryMinSize').addEventListener('change', refreshVisibility);
    $('galleryHideSmall').addEventListener('change', refreshVisibility);
    $('gallerySelectAll').addEventListener('click', () => {
      for (const item of visibleItems()) toggleSelection(item, true);
      updateCounts();
    });
    $('galleryClearSelection').addEventListener('click', () => {
      for (const item of state.items) toggleSelection(item, false);
      updateCounts();
    });
    $('galleryRescan').addEventListener('click', () => (state.request ? scan() : scanActiveTab()));
    $('gallerySave').addEventListener('click', () => save('files'));
    $('galleryZip').addEventListener('click', () => save('zip'));
    $('galleryCancel').addEventListener('click', () => state.busy?.abort());
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'session' && getWindowId() != null && changes[requestKey()]?.newValue) checkRequest().catch(() => {});
    });
    setInterval(() => checkRequest().catch(() => {}), 1000);
    renderPageHint();
    updateCounts();
    return checkRequest().catch(() => {});
  }

  function setJobsActive(active) {
    state.jobsActive = active;
    updateBadges();
  }

  /** Shows the how-to hint until a page has been scanned. */
  function renderPageHint() {
    if (!state.request) $('galleryPage').textContent = t('gallery.view.pageHint');
  }

  /** Re-renders counts, type filters, and card labels in the current language. */
  function refreshLanguage() {
    renderPageHint();
    renderTypeFilters();
    for (const item of state.items) if (item.meta) updateMeta(item);
    updateCounts();
  }

  return { start, showView, setJobsActive, refreshLanguage };
}
