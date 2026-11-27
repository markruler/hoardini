/* Per-tab media list in storage: network and page media, capture cards, preview association, and badges. */
import * as MediaUtils from "../shared/media-utils.js";
import { enqueue } from "./serial.js";

const MAX_STREAM_ITEMS = 60;
const MAX_DIRECT_ITEMS = 60;
const MAX_CAPTURE_ITEMS = 5;
const previewByTab = new Map();
const activeStreamByTab = new Map();
const keyFor = tabId => `media:${tabId}`;
const selectionKeyFor = tabId => `selection:${tabId}`;

function imageUrl(value) {
  if (typeof value !== "string" || value.length > 80000) return "";
  return /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(value) || /^https?:\/\//i.test(value) ? value : "";
}

function relatedPreview(tabId, url) {
  const preview = previewByTab.get(tabId);
  if (!preview || Date.now() - preview.capturedAt > 15000 || preview.visibleArea < 1500) return null;
  return normalizeUrl(preview.sourceUrl) === url ? preview : null;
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

/** Drops in-memory preview and playback state for a tab. */
function forgetTab(tabId) {
  previewByTab.delete(tabId);
  activeStreamByTab.delete(tabId);
}

/** Clears the active CHZZK playback identity for a tab (manual list clearing). */
function forgetActiveStream(tabId) {
  activeStreamByTab.delete(tabId);
}

export { keyFor, selectionKeyFor, normalizeUrl, addCaptureMedia, markActiveStream, addMedia, addPreview, forgetTab, forgetActiveStream };
