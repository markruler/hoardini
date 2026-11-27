/* Download actions: register a job with the background and open the side panel in the same click. */
import * as MediaUtils from "../shared/media-utils.js";
import { t } from "../shared/i18n/index.js";
import { state, $ } from "./state.js";

async function startDownloadJob(nextJob) {
  $("status").textContent = "";
  const registration = chrome.runtime.sendMessage({ type: "ENQUEUE_DOWNLOAD", tabId: state.tabId, windowId: state.windowId, job: nextJob });
  chrome.sidePanel.open({ windowId: state.windowId }).catch(() => {
    $("status").textContent = t("popup.job.queuedPanelOpen");
  });
  try {
    const response = await registration;
    if (!response?.ok) throw new Error(response?.error || t("popup.job.registerFailed"));
    $("status").textContent = response.queued > 1
      ? t("popup.job.queued", { count: response.queued })
      : t("popup.job.sent");
  } catch (error) {
    $("status").textContent = t("popup.job.startFailed", { error: error.message || error });
  }
}

async function download(item) {
  await startDownloadJob({
      kind: "direct",
      url: item.url,
      title: state.currentTabTitle || item.title,
      filename: MediaUtils.filename({ ...item, title: state.currentTabTitle || item.title }, true),
      format: item.format,
      frameId: item.frameId,
      referrer: item.frameUrl || state.currentTabUrl
  });
}

async function combine(item) {
  const candidateManifests = item.manifestUrls?.length ? item.manifestUrls : [item.url];
  const relatedManifests = [...new Set([
    ...candidateManifests.filter(url => url !== item.url),
    ...state.items.filter(entry => entry.format === item.format && entry.url !== item.url).map(entry => entry.url)
  ])].slice(0, 60);
  await startDownloadJob({
      kind: "stream",
      url: item.url,
      title: state.currentTabTitle || item.title,
      format: item.format,
      frameId: item.frameId,
      referrer: item.frameUrl || state.currentTabUrl,
      candidateManifests: candidateManifests.slice(0, 20),
      relatedManifests
  });
}

async function record(item) {
  await startDownloadJob({
    kind: "capture",
    url: item.url,
    title: state.currentTabTitle || item.title,
    format: t("popup.job.captureFormat"),
    frameId: item.frameId,
    expectedDuration: item.duration,
    captureId: item.captureId
  });
}

export { download, combine, record };
