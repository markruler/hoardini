importScripts("media-utils.js");

const MAX_STREAM_ITEMS = 60;
const MAX_DIRECT_ITEMS = 60;
const MAX_CAPTURE_ITEMS = 5;
const pending = new Map();
const previewByTab = new Map();
const activeStreamByTab = new Map();
const keyFor = tabId => `media:${tabId}`;
const selectionKeyFor = tabId => `selection:${tabId}`;

function enqueue(tabId, work) {
  const previous = pending.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  pending.set(tabId, next);
  const cleanup = () => { if (pending.get(tabId) === next) pending.delete(tabId); };
  next.then(cleanup, cleanup);
  return next;
}

function imageUrl(value) {
  if (typeof value !== "string" || value.length > 80000) return "";
  return /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(value) || /^https?:\/\//i.test(value) ? value : "";
}

function relatedPreview(tabId, url) {
  const preview = previewByTab.get(tabId);
  if (!preview || Date.now() - preview.capturedAt > 15000 || preview.visibleArea < 1500) return null;
  return normalizeUrl(preview.sourceUrl) === url ? preview : null;
}

function header(headers, name) {
  return headers?.find(h => h.name.toLowerCase() === name)?.value || "";
}

function normalizeUrl(url) {
  try { const parsed = new URL(url); parsed.hash = ""; return parsed.href; }
  catch { return url; }
}

function limitMediaItems(candidates) {
  const streams = candidates.filter(item => item.kind === "stream").slice(0, MAX_STREAM_ITEMS);
  const captures = candidates.filter(item => item.kind === "capture").slice(0, MAX_CAPTURE_ITEMS);
  const direct = candidates.filter(item => item.kind !== "stream" && item.kind !== "capture").slice(0, MAX_DIRECT_ITEMS);
  const kept = new Set([...streams, ...captures, ...direct]);
  return candidates.filter(item => kept.has(item));
}

async function saveMediaItems(tabId, items) {
  await chrome.storage.local.set({ [keyFor(tabId)]: items });
  await chrome.action.setBadgeText({ tabId, text: String(items.length) });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#7356e8" });
  chrome.runtime.sendMessage({ type: "MEDIA_UPDATED", tabId }).catch(() => {});
}

function addCaptureMedia(tabId, frameId, frameUrl, candidate) {
  const duration = Number(candidate?.duration) || 0;
  if (tabId < 0 || !/^https?:\/\//i.test(frameUrl) || duration <= 0) return;
  enqueue(tabId, async () => {
    const key = keyFor(tabId);
    const saved = await chrome.storage.local.get(key);
    const items = saved[key] || [];
    const existing = items.find(item => item.kind === "capture" && item.frameId === frameId);
    const captureId = String(candidate.captureId || "");
    // Pre-roll ads use their own shorter MediaSource; keep the longest session as the main video card.
    if (existing && existing.captureId !== captureId && existing.duration > duration + 2) return;
    const tabTitle = candidate.title || (await chrome.tabs.get(tabId).catch(() => null))?.title;
    const item = {
      id: existing?.id || crypto.randomUUID(),
      url: normalizeUrl(frameUrl),
      title: tabTitle || existing?.title || "Untitled media",
      site: new URL(frameUrl).hostname,
      source: "page",
      frameId,
      frameUrl,
      size: 0,
      width: Number(candidate.width) || existing?.width || 0,
      height: Number(candidate.height) || existing?.height || 0,
      duration,
      poster: "",
      thumbnail: imageUrl(candidate.thumbnail) || existing?.thumbnail || "",
      playbackId: "",
      discoveredAt: existing?.discoveredAt || Date.now(),
      captureId,
      kind: "capture",
      format: "MSE",
      downloadable: false
    };
    if (existing && JSON.stringify(existing) === JSON.stringify(item)) return;
    await saveMediaItems(tabId, limitMediaItems([item, ...items.filter(entry => entry !== existing)]));
  }).catch(() => {});
}

function markActiveStream(tabId, url) {
  const identity = MediaUtils.streamIdentity(url);
  if (!identity.startsWith("chzzk-clip:") || activeStreamByTab.has(tabId)) return;
  activeStreamByTab.set(tabId, identity);
  enqueue(tabId, async () => {
    const key = keyFor(tabId);
    const saved = await chrome.storage.local.get(key);
    const items = saved[key] || [];
    let changed = false;
    const updated = items.map(item => {
      const itemIdentity = MediaUtils.streamIdentity(item.url);
      if (!itemIdentity.startsWith("chzzk-clip:")) return item;
      const playbackActive = itemIdentity === identity;
      if (item.playbackActive === playbackActive) return item;
      changed = true;
      return { ...item, playbackActive };
    });
    if (!changed) return;
    await chrome.storage.local.set({ [key]: updated });
    chrome.runtime.sendMessage({ type: "MEDIA_UPDATED", tabId }).catch(() => {});
  }).catch(() => {});
}

function addMedia(tabId, candidate) {
  if (tabId < 0) return;
  enqueue(tabId, async () => {
    const type = MediaUtils.inspect(candidate.url, candidate.contentType);
    if (!type) return;
    const key = keyFor(tabId);
    const saved = await chrome.storage.local.get(key);
    const items = saved[key] || [];
    const url = normalizeUrl(candidate.url);
    const existing = items.find(item => item.url === url);
    const tabTitle = candidate.title || (await chrome.tabs.get(tabId).catch(() => null))?.title;
    const preview = relatedPreview(tabId, url);
    const poster = imageUrl(candidate.poster) || existing?.poster || "";
    const thumbnail = imageUrl(candidate.thumbnail) || preview?.image || existing?.thumbnail || poster;
    const item = {
      id: existing?.id || crypto.randomUUID(),
      url,
      title: tabTitle || existing?.title || "Untitled media",
      site: candidate.site || existing?.site || "",
      source: candidate.source || existing?.source || "network",
      frameId: Number.isInteger(candidate.frameId) && candidate.frameId >= 0 ? candidate.frameId : existing?.frameId ?? 0,
      frameUrl: candidate.frameUrl || existing?.frameUrl || "",
      size: candidate.size || existing?.size || 0,
      width: candidate.width || existing?.width || 0,
      height: candidate.height || existing?.height || 0,
      duration: candidate.duration || existing?.duration || 0,
      poster,
      thumbnail,
      playbackId: candidate.playbackId || preview?.playbackId || existing?.playbackId || "",
      discoveredAt: existing?.discoveredAt || Date.now(),
      playbackActive: MediaUtils.streamIdentity(url) === activeStreamByTab.get(tabId),
      primaryMedia: Boolean(candidate.primaryMedia || existing?.primaryMedia),
      ...type
    };
    if (existing && JSON.stringify(existing) === JSON.stringify(item)) return;
    await saveMediaItems(tabId, limitMediaItems([item, ...items.filter(entry => entry.url !== url)]));
  }).catch(() => {});
}

function addPreview(tabId, candidate) {
  const image = imageUrl(candidate?.image);
  if (!image || !Number.isFinite(candidate.capturedAt)) return;
  const preview = {
    image,
    sourceUrl: candidate.sourceUrl || "",
    playbackId: String(candidate.playbackId || ""),
    playing: Boolean(candidate.playing),
    visibleArea: Number(candidate.visibleArea) || 0,
    width: Number(candidate.width) || 0,
    height: Number(candidate.height) || 0,
    duration: Number(candidate.duration) || 0,
    capturedAt: candidate.capturedAt
  };
  if (preview.visibleArea < 1500) return;
  previewByTab.set(tabId, preview);
  enqueue(tabId, async () => {
    const key = keyFor(tabId);
    const stored = await chrome.storage.local.get(key);
    const items = stored[key] || [];
    let changed = false;
    const updated = items.map(item => {
      const exact = normalizeUrl(preview.sourceUrl) === item.url;
      const recentStream = item.kind === "stream" && preview.playing &&
        item.discoveredAt >= preview.capturedAt - 3000 && item.discoveredAt <= preview.capturedAt + 500;
      const replaceable = !item.thumbnail || item.playbackId === preview.playbackId || item.thumbnail === item.poster;
      if (!(exact || recentStream) || !replaceable) return item;
      changed = true;
      return {
        ...item,
        thumbnail: preview.image,
        playbackId: preview.playbackId,
        width: item.adaptiveMaster ? 0 : item.width || preview.width,
        height: item.adaptiveMaster ? 0 : item.height || preview.height,
        duration: item.duration || preview.duration
      };
    });
    if (changed) {
      await chrome.storage.local.set({ [key]: updated });
      chrome.runtime.sendMessage({ type: "MEDIA_UPDATED", tabId }).catch(() => {});
    }
  }).catch(() => {});
}

chrome.webRequest.onHeadersReceived.addListener(details => {
  if (details.tabId < 0 || details.method !== "GET" || details.statusCode >= 400) return;
  const contentType = header(details.responseHeaders, "content-type");
  if (MediaUtils.isSegment(details.url, contentType)) {
    markActiveStream(details.tabId, details.url);
    return;
  }
  const type = MediaUtils.inspect(details.url, contentType);
  if (!type) return;
  const size = Number(header(details.responseHeaders, "content-length")) || 0;
  addMedia(details.tabId, {
    url: details.url,
    contentType,
    size,
    source: "network",
    frameId: details.frameId,
    frameUrl: details.documentUrl || ""
  });
}, { urls: ["http://*/*", "https://*/*"] }, ["responseHeaders"]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ENQUEUE_DOWNLOAD" && Number.isInteger(message.tabId)) {
    let url;
    try { url = new URL(message.job?.url); }
    catch { sendResponse({ ok: false, error: "다운로드 주소가 올바르지 않습니다." }); return; }
    if (!Number.isInteger(message.windowId) || !/^https?:$/.test(url.protocol) || !["direct", "stream", "capture"].includes(message.job?.kind)) {
      sendResponse({ ok: false, error: "지원하지 않는 다운로드 작업입니다." });
      return;
    }
    const key = `job:window:${message.windowId}`;
    enqueue(key, async () => {
      const saved = (await chrome.storage.session.get(key))[key];
      const queue = Array.isArray(saved) ? saved : saved ? [saved] : [];
      queue.push({ ...message.job, tabId: message.tabId });
      const updated = queue.slice(-10);
      await chrome.storage.session.set({ [key]: updated });
      chrome.runtime.sendMessage({ type: "START_STREAM", windowId: message.windowId }).catch(() => {});
      sendResponse({ ok: true, queued: updated.length });
    }).catch(error => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === "PAGE_MEDIA") {
    if (sender.tab?.id !== undefined && Array.isArray(message.items)) {
      for (const item of message.items) {
        addMedia(sender.tab.id, {
          ...item,
          title: sender.tab.title || item.title,
          site: new URL(sender.tab.url || item.url).hostname,
          source: "page",
          frameId: sender.frameId,
          frameUrl: sender.url || ""
        });
      }
    }
    sendResponse({ ok: true });
    return;
  }
  if (message?.type === "MSE_MEDIA") {
    if (sender.tab?.id !== undefined && message.item) {
      addCaptureMedia(sender.tab.id, sender.frameId ?? 0, sender.url || "", {
        ...message.item,
        title: sender.tab.title || message.item.title
      });
    }
    sendResponse({ ok: true });
    return;
  }
  if (message?.type === "VIDEO_PREVIEW") {
    if (sender.tab?.id !== undefined) addPreview(sender.tab.id, message.preview);
    sendResponse({ ok: true });
    return;
  }
  if (message?.type === "AREA_MEDIA_SELECTED" && sender.tab?.id !== undefined) {
    const tabId = sender.tab.id;
    (async () => {
      await (pending.get(tabId) || Promise.resolve()).catch(() => {});
      const raw = message.selection || {};
      const sourceUrls = [...new Set((Array.isArray(raw.sourceUrls) ? raw.sourceUrls : [])
        .slice(0, 40).map(normalizeUrl).filter(url => /^https?:\/\//i.test(url)))];
      const playbackIds = [...new Set((Array.isArray(raw.playbackIds) ? raw.playbackIds : [])
        .slice(0, 20).map(String).filter(Boolean))];
      const frameUrls = [...new Set((Array.isArray(raw.frameUrls) ? raw.frameUrls : [])
        .slice(0, 20).map(normalizeUrl).filter(url => /^https?:\/\//i.test(url)))];
      const key = keyFor(tabId);
      const stored = await chrome.storage.local.get(key);
      const items = stored[key] || [];
      const matchedIds = items.filter(item => {
        const selectedFrame = item.frameUrl && frameUrls.includes(normalizeUrl(item.frameUrl));
        const sameFrameMedia = (item.frameId ?? 0) === sender.frameId &&
          (sourceUrls.includes(normalizeUrl(item.url)) || playbackIds.includes(item.playbackId));
        return selectedFrame || sameFrameMedia;
      }).map(item => item.id);
      const selection = {
        frameId: sender.frameId,
        sourceUrls,
        playbackIds,
        frameUrls,
        matchedIds,
        mediaCount: Math.max(0, Number(raw.mediaCount) || 0),
        selectedAt: Date.now()
      };
      await chrome.storage.session.set({ [selectionKeyFor(tabId)]: selection });
      chrome.tabs.sendMessage(tabId, { type: "STOP_AREA_PICKER" }).catch(() => {});
      chrome.runtime.sendMessage({ type: "MEDIA_SELECTION_UPDATED", tabId }).catch(() => {});
      sendResponse({ ok: true, matched: matchedIds.length });
    })().catch(error => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === "CLEAR_MEDIA" && Number.isInteger(message.tabId)) {
    activeStreamByTab.delete(message.tabId);
    chrome.storage.local.remove(keyFor(message.tabId)).then(async () => {
      await chrome.action.setBadgeText({ tabId: message.tabId, text: "" });
      sendResponse({ ok: true });
    }).catch(error => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  previewByTab.delete(tabId);
  activeStreamByTab.delete(tabId);
  chrome.storage.local.remove(keyFor(tabId)).catch(() => {});
  chrome.storage.session.remove(selectionKeyFor(tabId)).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  previewByTab.delete(tabId);
  activeStreamByTab.delete(tabId);
  chrome.storage.local.remove(keyFor(tabId)).catch(() => {});
  chrome.storage.session.remove(selectionKeyFor(tabId)).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
});
