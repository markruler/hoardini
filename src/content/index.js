/* Isolated-world content script entry: wires media discovery, previews, the area picker, and capture relays. */
import "./i18n.js";
import { loadLanguage, watchLanguage } from "../shared/i18n/settings.js";
import { lifecycle, listeners, onStop } from "./runtime.js";
import { sendPreview, forgetVideo } from "./preview.js";
import { scan, scheduleScan, resetSeen } from "./scan.js";
import { discoverChzzkClip } from "./chzzk.js";
import { startPicker, stopPicker } from "./area-picker.js";
import { onPageFetchPort } from "./page-fetch-port.js";
import { connectMseHook } from "./mse-relay.js";

/** Starts discovery; returns early when the extension context was invalidated during the first scan. */
function start() {
  let observer;
  onStop(() => observer?.disconnect());
  scan();
  discoverChzzkClip().catch(() => {});
  connectMseHook();
  observer = new MutationObserver(scheduleScan);
  if (lifecycle.stopped) return;
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "type", "poster"]
  });
  document.addEventListener("loadedmetadata", event => {
    if (event.target instanceof HTMLVideoElement) sendPreview(event.target, true);
    scheduleScan();
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("loadeddata", event => {
    if (event.target instanceof HTMLVideoElement) sendPreview(event.target, true);
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("play", event => {
    if (event.target instanceof HTMLVideoElement) {
      sendPreview(event.target, true);
      setTimeout(() => sendPreview(event.target), 1200);
    }
    scheduleScan();
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("timeupdate", event => {
    if (event.target instanceof HTMLVideoElement) sendPreview(event.target);
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("loadstart", event => {
    if (event.target instanceof HTMLVideoElement) {
      forgetVideo(event.target);
      sendPreview(event.target, true);
    }
  }, { capture: true, signal: listeners.signal });
  chrome.runtime.onConnect.addListener(onPageFetchPort);
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "START_AREA_PICKER") {
      startPicker();
      sendResponse({ ok: true });
    } else if (message?.type === "STOP_AREA_PICKER") {
      stopPicker();
      sendResponse({ ok: true });
    } else if (message?.type === "RESCAN_MEDIA") {
      resetSeen();
      Promise.all([Promise.resolve(scan()), discoverChzzkClip()])
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
  });
}

loadLanguage();
watchLanguage(() => {});
start();
