/* Side-panel download queue per window and job construction for the reel controller's save button. */
import { t } from "../shared/i18n/index.js";
import * as MediaUtils from "../shared/media-utils.js";
import { enqueue } from "./serial.js";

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
  if (!/^https?:\/\//i.test(pageUrl)) return { ok: false, error: t("background.reel.unsupportedPage") };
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
    return { ok: true, job: { kind: "capture", url: pageUrl, title, format: t("background.reel.captureFormat"), frameId, expectedDuration: Number(capture.duration), captureId: String(capture.captureId) } };
  }
  return { ok: false, error: t("background.reel.noPlayback") };
}

export { enqueueJob, reelJob };
