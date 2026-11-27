/* Page media discovery: media elements, linked media files, and already fetched media resources. */
import { lifecycle, onStop, sendMessage, absoluteUrl } from "./runtime.js";
import { stateFor, sendPreview } from "./preview.js";

let scanTimer;
const seen = new Set();
const MAX_LINKED_MEDIA = 80;
const MEDIA_FILE_PATTERN = /\.(mp3|m4a|aac|oga|ogg|opus|wav|flac|weba|mp4|m4v|webm|mov)(?:[?#]|$)/i;

onStop(() => clearTimeout(scanTimer));

function scan() {
  if (lifecycle.stopped) return;
  const items = [];
  for (const video of document.querySelectorAll("video")) sendPreview(video);
  if (lifecycle.stopped) return;
  for (const element of document.querySelectorAll("video, audio, source")) {
    const parent = element.closest("video, audio");
    const url = element.currentSrc || element.src || element.getAttribute("src");
    if (!url) continue;
    const absolute = absoluteUrl(url);
    if (!/^https?:\/\//i.test(absolute) || seen.has(absolute)) continue;
    seen.add(absolute);
    const video = parent?.tagName === "VIDEO" ? parent : null;
    const state = video ? stateFor(video) : null;
    items.push({
      url: absolute,
      contentType: element.getAttribute("type") || "",
      title: document.title,
      width: video?.videoWidth || 0,
      height: video?.videoHeight || 0,
      duration: video && Number.isFinite(video.duration) ? video.duration : 0,
      poster: video ? absoluteUrl(video.poster || "") : "",
      playbackId: state?.playbackId || ""
    });
  }
  items.push(...linkedMedia());
  if (items.length) return sendMessage({ type: "PAGE_MEDIA", items });
  return Promise.resolve();
}

/** Finds media files referenced by links or already fetched by the page (audio included). */
function linkedMedia() {
  const items = [];
  const addUrl = value => {
    if (items.length >= MAX_LINKED_MEDIA) return;
    const absolute = absoluteUrl(value || "");
    if (!/^https?:\/\//i.test(absolute) || seen.has(absolute) || !MEDIA_FILE_PATTERN.test(absolute)) return;
    seen.add(absolute);
    items.push({ url: absolute, contentType: "", title: document.title });
  };
  for (const anchor of document.querySelectorAll("a[href]")) addUrl(anchor.getAttribute("href"));
  if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
    for (const entry of performance.getEntriesByType("resource")) addUrl(entry.name);
  }
  return items;
}

function scheduleScan() {
  if (lifecycle.stopped) return;
  clearTimeout(scanTimer);
  scanTimer = setTimeout(scan, 350);
}

/** Forgets reported URLs so a manual rescan reports everything again. */
function resetSeen() {
  seen.clear();
}

export { scan, scheduleScan, resetSeen };
