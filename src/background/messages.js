/* Runtime message router for the popup, side panel, content scripts, and reel controller. */
import { t } from "../shared/i18n/index.js";
import { saveImage } from "./downloads.js";
import { enqueueJob, reelJob } from "./jobs.js";
import {
  keyFor, selectionKeyFor, normalizeUrl, addCaptureMedia, addMedia, addPreview, forgetActiveStream,
} from "./media-store.js";
import { whenIdle } from "./serial.js";

/** Registers the single onMessage listener; async handlers return true to keep sendResponse open. */
function registerMessages() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "ENQUEUE_DOWNLOAD" && Number.isInteger(message.tabId)) {
      let url;
      try { url = new URL(message.job?.url); }
      catch { sendResponse({ ok: false, error: t("background.queue.invalidUrl") }); return; }
      if (!Number.isInteger(message.windowId) || !/^https?:$/.test(url.protocol) || !["direct", "stream", "capture"].includes(message.job?.kind)) {
        sendResponse({ ok: false, error: t("background.queue.unsupportedJob") });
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
        sendResponse({ ok: false, error: t("background.reel.noTab") });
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
        sendResponse({ ok: false, error: t("background.gallery.unsupportedPage") });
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
        await whenIdle(tabId);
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
      forgetActiveStream(message.tabId);
      chrome.storage.local.remove(keyFor(message.tabId)).then(async () => {
        await chrome.action.setBadgeText({ tabId: message.tabId, text: "" });
        sendResponse({ ok: true });
      }).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
  });
}

export { registerMessages };
