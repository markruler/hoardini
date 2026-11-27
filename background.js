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
      audioOnly: Boolean(candidate.audioOnly),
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

const IMAGE_DOWNLOAD_TIMEOUT_MS = 60000;
const DOWNLOAD_ERRORS = {
  SERVER_FORBIDDEN: "서버가 요청을 거부했습니다 (403).",
  SERVER_UNAUTHORIZED: "로그인이 필요한 이미지입니다.",
  SERVER_BAD_CONTENT: "서버가 이미지를 찾지 못했습니다.",
  NETWORK_FAILED: "네트워크 오류로 받지 못했습니다.",
  FILE_NO_SPACE: "저장 공간이 부족합니다.",
  USER_CANCELED: "다운로드가 취소되었습니다."
};

/** Waits until a chrome.downloads item completes or is interrupted, so the caller can report the real result. */
function waitForDownload(id) {
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(listener);
      resolve(result);
    };
    const listener = delta => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === "complete") finish({ ok: true });
      else if (delta.state.current === "interrupted") finish({ ok: false, error: DOWNLOAD_ERRORS[delta.error?.current] || `다운로드가 중단되었습니다 (${delta.error?.current || "알 수 없음"}).` });
    };
    const timer = setTimeout(() => finish({ ok: true, pending: true }), IMAGE_DOWNLOAD_TIMEOUT_MS);
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id }).then(([item]) => {
      if (item?.state === "complete") finish({ ok: true });
      else if (item?.state === "interrupted") finish({ ok: false, error: DOWNLOAD_ERRORS[item.error] || `다운로드가 중단되었습니다 (${item.error}).` });
    }).catch(() => {});
  });
}

/** Saves one photo from the reel controller's photo button under Hoardini/<page title>/. */
async function saveImage(message, sender) {
  const url = String(message.url || "");
  if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) throw new Error("저장할 수 없는 이미지 주소입니다.");
  const folder = MediaUtils.cleanName(message.title || sender.tab?.title || "images", "images");
  const name = MediaUtils.cleanName(message.name || "image", "image");
  const filename = `Hoardini/${folder}/${name}`;
  const id = await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  const result = await waitForDownload(id);
  if (!result.ok) throw new Error(result.error);
  return { id, filename: name };
}

/** Appends a job to the window's download queue (max 10) and wakes the side panel; resolves to the queue length. */
async function enqueueJob(windowId, tabId, job) {
  const key = `job:window:${windowId}`;
  return enqueue(key, async () => {
    const saved = (await chrome.storage.session.get(key))[key];
    const queue = Array.isArray(saved) ? saved : saved ? [saved] : [];
    queue.push({ ...job, tabId });
    const updated = queue.slice(-10);
    await chrome.storage.session.set({ [key]: updated });
    chrome.runtime.sendMessage({ type: "START_STREAM", windowId }).catch(() => {});
    return updated.length;
  });
}

/** Builds a direct or playback-capture job for the reel controller's save button. */
function reelJob(message, sender) {
  const pageUrl = sender.url || sender.tab?.url || "";
  const src = String(message.src || "");
  const title = String(message.title || sender.tab?.title || "media").slice(0, 200);
  const frameId = sender.frameId ?? 0;
  if (!/^https?:\/\//i.test(pageUrl)) return { ok: false, error: "이 페이지에서는 저장할 수 없습니다." };
  if (/^https?:\/\//i.test(src)) {
    const type = MediaUtils.inspect(src, "");
    if (type?.kind === "stream") {
      return { ok: true, job: { kind: "stream", url: src, title, format: type.format, frameId, referrer: pageUrl, candidateManifests: [src], relatedManifests: [] } };
    }
    const format = type?.format || "MP4";
    return { ok: true, job: { kind: "direct", url: src, title, format, filename: MediaUtils.filename({ url: src, title, format }, true), frameId, referrer: pageUrl } };
  }
  const capture = message.capture;
  if (src.startsWith("blob:") && capture?.captureId && Number(capture.duration) > 0) {
    return { ok: true, job: { kind: "capture", url: pageUrl, title, format: "녹화", frameId, expectedDuration: Number(capture.duration), captureId: String(capture.captureId) } };
  }
  return { ok: false, error: "재생 정보를 찾지 못했습니다. 영상이 재생된 뒤 다시 눌러 주세요." };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ENQUEUE_DOWNLOAD" && Number.isInteger(message.tabId)) {
    let url;
    try { url = new URL(message.job?.url); }
    catch { sendResponse({ ok: false, error: "다운로드 주소가 올바르지 않습니다." }); return; }
    if (!Number.isInteger(message.windowId) || !/^https?:$/.test(url.protocol) || !["direct", "stream", "capture"].includes(message.job?.kind)) {
      sendResponse({ ok: false, error: "지원하지 않는 다운로드 작업입니다." });
      return;
    }
    enqueueJob(message.windowId, message.tabId, message.job)
      .then(queued => sendResponse({ ok: true, queued }))
      .catch(error => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === "IMAGE_SAVE") {
    saveImage(message, sender)
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }
  if (message?.type === "REEL_SAVE") {
    const tab = sender.tab;
    if (!Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId)) {
      sendResponse({ ok: false, error: "저장할 탭을 찾을 수 없습니다." });
      return;
    }
    // Call open() synchronously while the click's user gesture is still valid; enqueue afterwards.
    const opened = chrome.sidePanel.open({ windowId: tab.windowId }).then(() => true, () => false);
    const job = reelJob(message, sender);
    if (!job.ok) {
      sendResponse({ ok: false, error: job.error });
      return;
    }
    enqueueJob(tab.windowId, tab.id, job.job)
      .then(async queued => sendResponse({ ok: true, queued, kind: job.job.kind, panelOpened: await opened }))
      .catch(error => sendResponse({ ok: false, error: String(error) }));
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
  if (message?.type === "OPEN_IMAGE_GALLERY") {
    const pageUrl = String(message.pageUrl || "");
    if (!Number.isInteger(message.tabId) || !Number.isInteger(message.windowId) || !/^https?:\/\//i.test(pageUrl)) {
      sendResponse({ ok: false, error: "이 페이지에서는 이미지를 찾을 수 없습니다." });
      return;
    }
    const request = { tabId: message.tabId, title: String(message.title || "").slice(0, 200), pageUrl, requestedAt: Date.now() };
    chrome.storage.session.set({ [`gallery:window:${message.windowId}`]: request })
      .then(() => sendResponse({ ok: true }))
      .catch(error => sendResponse({ ok: false, error: String(error) }));
    return true;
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
