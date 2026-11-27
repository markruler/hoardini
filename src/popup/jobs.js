/* Download actions: register a job with the background and open the side panel in the same click. */
import * as MediaUtils from "../shared/media-utils.js";
import { state, $ } from "./state.js";

async function startDownloadJob(nextJob) {
  $("status").textContent = "";
  const registration = chrome.runtime.sendMessage({ type: "ENQUEUE_DOWNLOAD", tabId: state.tabId, windowId: state.windowId, job: nextJob });
  chrome.sidePanel.open({ windowId: state.windowId }).catch(() => {
    $("status").textContent = "작업을 대기열에 추가했습니다. 열려 있는 사이드 패널에서 이어서 진행합니다.";
  });
  try {
    const response = await registration;
    if (!response?.ok) throw new Error(response?.error || "백그라운드에서 작업을 등록하지 못했습니다.");
    $("status").textContent = response.queued > 1
      ? `다운로드 작업을 대기열에 추가했습니다. 현재 ${response.queued}개가 대기 중입니다.`
      : "다운로드 작업을 Chrome 사이드 패널에 전달했습니다.";
  } catch (error) {
    $("status").textContent = `다운로드 작업을 시작할 수 없습니다: ${error.message || error}`;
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
    format: "녹화",
    frameId: item.frameId,
    expectedDuration: item.duration,
    captureId: item.captureId
  });
}

export { download, combine, record };
