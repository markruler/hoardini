let tabId = null;
let windowId = null;
let currentTabTitle = "";
let currentTabUrl = "";
let activeFilter = "all";
let items = [];
let selection = null;
let diagnostic = null;

const DIAGNOSTIC_KEY = "diagnostic:last";

const $ = id => document.getElementById(id);

function formatSize(bytes) {
  if (!bytes) return "크기 알 수 없음";
  const unit = bytes >= 1024 * 1024 ? "MB" : "KB";
  const value = unit === "MB" ? bytes / 1048576 : bytes / 1024;
  return `${value.toFixed(1)} ${unit}`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 1) return "";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatDiagnosticBytes(bytes) {
  return Number.isFinite(bytes) ? `${(bytes / 1048576).toFixed(1)} MB` : "알 수 없음";
}

function diagnosticReport() {
  if (!diagnostic) return "";
  const stale = diagnostic.status === "running" && Date.now() - diagnostic.updatedAt > 12000;
  const status = stale ? "비정상 종료 추정" : ({ running: "진행 중", failed: "실패" }[diagnostic.status] || diagnostic.status);
  const memory = diagnostic.memory
    ? `${formatDiagnosticBytes(diagnostic.memory.usedBytes)} 사용 / ${formatDiagnosticBytes(diagnostic.memory.totalBytes)} 할당 / ${formatDiagnosticBytes(diagnostic.memory.limitBytes)} 한도`
    : "확인 불가";
  return [
    "Hoardini 진단 보고서",
    `버전: ${diagnostic.version || "알 수 없음"}`,
    `상태: ${status}`,
    `단계: ${diagnostic.phase || "알 수 없음"}`,
    `상세: ${diagnostic.detail || "없음"}`,
    `시작: ${diagnostic.startedAt ? new Date(diagnostic.startedAt).toISOString() : "알 수 없음"}`,
    `마지막 기록: ${diagnostic.updatedAt ? new Date(diagnostic.updatedAt).toISOString() : "알 수 없음"}`,
    `미디어: ${diagnostic.job?.kind || "알 수 없음"} / ${diagnostic.job?.format || "알 수 없음"} / ${diagnostic.job?.host || "알 수 없음"}`,
    `메모리: ${memory}`,
    `오류: ${diagnostic.error?.name || "없음"}: ${diagnostic.error?.message || "없음"}`,
    diagnostic.error?.stack ? `스택:\n${diagnostic.error.stack}` : "스택: 없음",
    `브라우저: ${diagnostic.userAgent || navigator.userAgent}`
  ].join("\n");
}

function renderDiagnostic() {
  const visible = diagnostic && ["running", "failed"].includes(diagnostic.status);
  const panel = $("diagnosticPanel");
  panel.classList.toggle("visible", Boolean(visible));
  if (!visible) {
    panel.removeAttribute("open");
    return;
  }
  const stale = diagnostic.status === "running" && Date.now() - diagnostic.updatedAt > 12000;
  $("diagnosticState").textContent = diagnostic.status === "failed" ? "실패" : stale ? "비정상 종료" : "진행 중";
  $("diagnosticSummary").textContent = diagnostic.status === "failed"
    ? `최근 작업이 ‘${diagnostic.phase || "알 수 없는 단계"}’에서 실패했습니다. 아래 버튼으로 오류 내용을 복사할 수 있습니다.`
    : stale
      ? `이전 작업이 ‘${diagnostic.phase || "알 수 없는 단계"}’에서 비정상 종료된 것으로 보입니다.`
      : `현재 ‘${diagnostic.phase || "작업 준비"}’ 단계의 진단 정보를 기록하고 있습니다.`;
}

function displayTitle(item) {
  if (currentTabTitle) return currentTabTitle;
  if (item.title && item.title !== "Untitled media") return item.title;
  try {
    const path = decodeURIComponent(new URL(item.url).pathname.split("/").pop() || "");
    if (path && path.length > 2 && path.length < 90 && !/^[a-f0-9]{24,}$/i.test(path)) return path;
  } catch { /* fall back to page title */ }
  return item.title || "제목 없는 미디어";
}

function render() {
  const selectedItems = selection ? items.filter(matchesSelection) : items;
  const scopedItems = MediaUtils.preferredPageMedia(selectedItems, currentTabUrl);
  const groupedItems = orderCapturesLast(MediaUtils.groupStreams(scopedItems));
  const counts = {
    all: groupedItems.length,
    video: groupedItems.filter(item => matchesFilter(item, "video")).length,
    audio: groupedItems.filter(item => matchesFilter(item, "audio")).length,
    stream: groupedItems.filter(item => item.kind === "stream").length
  };
  $("count").textContent = counts.all;
  for (const key of Object.keys(counts)) $(`${key}Count`).textContent = counts[key];
  const visible = groupedItems.filter(item => matchesFilter(item, activeFilter));
  $("selectionBar").classList.toggle("visible", Boolean(selection));
  $("emptyState").classList.toggle("visible", visible.length === 0);
  $("emptyState").querySelector("h3").textContent = selection && !scopedItems.length
    ? "선택한 영역에서 미디어를 찾지 못했습니다"
    : scopedItems.length ? "이 종류의 미디어가 없습니다" : "아직 미디어가 없습니다";
  $("emptyState").querySelector("p").textContent = selection && !scopedItems.length
    ? "영상을 먼저 재생한 뒤 더 넓은 상위 영역을 다시 선택해 보세요."
    : scopedItems.length
    ? "다른 종류를 선택해 감지된 미디어를 확인하세요."
    : "이 페이지에서 동영상이나 오디오를 재생하면 감지된 파일이 여기에 표시됩니다.";
  $("mediaList").replaceChildren(...visible.map(createCard));
}

/** Places playback-capture cards after files and manifests because they take real playback time. */
function orderCapturesLast(list) {
  return [...list.filter(item => item.kind !== "capture"), ...list.filter(item => item.kind === "capture")];
}

/** Returns whether an item belongs to a filter tab; playback captures count as video, or audio when audio-only. */
function matchesFilter(item, filter) {
  if (filter === "all") return true;
  if (item.kind === "capture") return filter === (item.audioOnly ? "audio" : "video");
  return item.kind === filter;
}

function matchesSelection(item) {
  if (!selection) return false;
  if (selection.matchedIds?.includes(item.id)) return true;
  if (item.frameUrl && selection.frameUrls?.includes(item.frameUrl)) return true;
  if ((item.frameId ?? 0) !== selection.frameId) return false;
  return selection.sourceUrls?.includes(item.url) || Boolean(item.playbackId && selection.playbackIds?.includes(item.playbackId));
}

function createCard(item) {
  const card = document.createElement("article");
  card.className = `media-card ${item.kind}`;
  const thumb = document.createElement("div");
  thumb.className = "media-thumb";
  thumb.textContent = { audio: "♫", stream: "≋", capture: "●" }[item.kind] || "▶";
  if (item.thumbnail && (/^data:image\/jpeg;base64,/i.test(item.thumbnail) || /^https?:\/\//i.test(item.thumbnail))) {
    const image = document.createElement("img");
    image.src = item.thumbnail;
    image.alt = "";
    image.onload = () => thumb.classList.add("has-image");
    image.onerror = () => image.remove();
    thumb.append(image);
  }
  const body = document.createElement("div");
  body.className = "media-body";
  const title = document.createElement("div");
  title.className = "media-title";
  title.title = item.url;
  title.textContent = displayTitle(item);
  const meta = document.createElement("div");
  meta.className = "media-meta";
  const tag = document.createElement("span");
  tag.className = "media-tag";
  tag.textContent = item.kind === "capture" ? (item.audioOnly ? "오디오 녹화" : "재생 녹화") : item.format;
  const details = document.createElement("span");
  details.textContent = item.kind === "capture" ? [
    "실시간",
    formatDuration(item.duration),
    item.height ? `${item.height}p` : "",
    "처음부터 재생"
  ].filter(Boolean).join(" · ") : [
    item.primaryMedia ? "메인 클립" : item.playbackActive ? "현재 재생 중" : "",
    formatDuration(item.duration),
    item.adaptiveMaster ? "최고 화질 자동 선택" : item.height ? `${item.height}p` : "",
    item.kind === "stream" ? item.variantCount > 1 ? `자동 선택 · 후보 ${item.variantCount}개` : "합쳐 저장" : formatSize(item.size)
  ].filter(Boolean).join(" · ");
  meta.append(tag, details);
  body.append(title, meta);
  const button = document.createElement("button");
  button.className = "media-action";
  button.type = "button";
  button.title = item.kind === "capture" ? "처음부터 재생하며 녹화" : item.downloadable ? "파일 다운로드" : "세그먼트를 합쳐 다운로드";
  button.setAttribute("aria-label", button.title);
  button.textContent = "↓";
  button.addEventListener("click", () => {
    if (item.kind === "capture") record(item);
    else if (item.downloadable) download(item);
    else combine(item);
  });
  card.append(thumb, body, button);
  return card;
}

async function startDownloadJob(nextJob) {
  $("status").textContent = "";
  const registration = chrome.runtime.sendMessage({ type: "ENQUEUE_DOWNLOAD", tabId, windowId, job: nextJob });
  chrome.sidePanel.open({ windowId }).catch(() => {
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
      title: currentTabTitle || item.title,
      filename: MediaUtils.filename({ ...item, title: currentTabTitle || item.title }, true),
      format: item.format,
      frameId: item.frameId,
      referrer: item.frameUrl || currentTabUrl
  });
}

async function combine(item) {
  const candidateManifests = item.manifestUrls?.length ? item.manifestUrls : [item.url];
  const relatedManifests = [...new Set([
    ...candidateManifests.filter(url => url !== item.url),
    ...items.filter(entry => entry.format === item.format && entry.url !== item.url).map(entry => entry.url)
  ])].slice(0, 60);
  await startDownloadJob({
      kind: "stream",
      url: item.url,
      title: currentTabTitle || item.title,
      format: item.format,
      frameId: item.frameId,
      referrer: item.frameUrl || currentTabUrl,
      candidateManifests: candidateManifests.slice(0, 20),
      relatedManifests
  });
}

async function record(item) {
  await startDownloadJob({
    kind: "capture",
    url: item.url,
    title: currentTabTitle || item.title,
    format: "녹화",
    frameId: item.frameId,
    expectedDuration: item.duration,
    captureId: item.captureId
  });
}

/** Shows the per-site short-form controller toggle on supported pages. */
async function setupReelToggle() {
  const site = HoardiniReel.siteOf(currentTabUrl);
  const toggle = $("reelToggle");
  toggle.classList.toggle("visible", Boolean(site));
  if (!site) return;
  const key = HoardiniReel.SETTINGS_KEY;
  const render = enabled => {
    toggle.textContent = enabled ? "컨트롤러 켜짐" : "컨트롤러 꺼짐";
    toggle.setAttribute("aria-pressed", String(enabled));
  };
  const saved = (await chrome.storage.local.get(key))[key] || {};
  render(saved[site] !== false);
  toggle.addEventListener("click", async () => {
    const current = (await chrome.storage.local.get(key))[key] || {};
    const enabled = current[site] === false;
    await chrome.storage.local.set({ [key]: { ...current, [site]: enabled } });
    render(enabled);
  });
}

async function refresh() {
  if (tabId === null) return;
  const key = `media:${tabId}`;
  const selectionKey = `selection:${tabId}`;
  const [result, selectionResult] = await Promise.all([
    chrome.storage.local.get([key, DIAGNOSTIC_KEY]),
    chrome.storage.session.get(selectionKey)
  ]);
  const saved = result[key] || [];
  diagnostic = result[DIAGNOSTIC_KEY] || null;
  selection = selectionResult[selectionKey] || null;
  items = saved.filter(item => !MediaUtils.isSegment(item.url, item.format === "MP2T" ? "video/mp2t" : item.format === "ISO.SEGMENT" ? "video/iso.segment" : ""));
  if (items.length !== saved.length) {
    await chrome.storage.local.set({ [key]: items });
    await chrome.action.setBadgeText({ tabId, text: items.length ? String(items.length) : "" });
  }
  renderDiagnostic();
  render();
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    $("pageTitle").textContent = "활성 탭이 없습니다";
    $("pageDomain").textContent = "웹페이지를 열어 시작하세요";
    render();
    return;
  }
  tabId = tab.id;
  windowId = tab.windowId;
  currentTabTitle = tab.title || "";
  currentTabUrl = tab.url || "";
  $("pageTitle").textContent = tab.title || "제목 없는 페이지";
  try { $("pageDomain").textContent = new URL(tab.url).hostname; }
  catch { $("pageDomain").textContent = "이 페이지는 감지할 수 없습니다"; }
  await setupReelToggle();
  await refresh();
}

async function sendPageMessage(message) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, message);
    if (response?.ok) return response;
    if (response?.error) throw new Error(response.error);
  } catch (error) {
    if (!/^https?:\/\//i.test(currentTabUrl)) throw error;
  }

  if (!/^https?:\/\//i.test(currentTabUrl)) throw new Error("이 페이지에는 미디어 스캐너를 설치할 수 없습니다.");
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
  } catch (error) {
    throw new Error(`페이지에 미디어 스캐너를 다시 연결할 수 없습니다: ${error.message || error}`);
  }
  const response = await chrome.tabs.sendMessage(tabId, message);
  if (!response?.ok) throw new Error(response?.error || "페이지의 미디어 스캐너가 응답하지 않습니다.");
  return response;
}

for (const button of document.querySelectorAll(".filter")) {
  button.addEventListener("click", () => {
    activeFilter = button.dataset.filter;
    for (const filter of document.querySelectorAll(".filter")) {
      const active = filter === button;
      filter.classList.toggle("active", active);
      filter.setAttribute("aria-selected", String(active));
    }
    render();
  });
}

$("clearButton").addEventListener("click", async () => {
  if (tabId === null) return;
  const result = await chrome.runtime.sendMessage({ type: "CLEAR_MEDIA", tabId });
  if (result?.ok) { items = []; render(); }
});

$("reloadButton").addEventListener("click", async () => {
  if (tabId === null) return;
  const button = $("reloadButton");
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "읽는 중…";
  $("status").textContent = "";
  try {
    await sendPageMessage({ type: "RESCAN_MEDIA" });
    await refresh();
    $("status").textContent = "현재 페이지의 미디어를 다시 확인했습니다.";
  } catch (error) {
    $("status").textContent = `미디어를 다시 읽을 수 없습니다: ${error.message || error}`;
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
});

$("selectAreaButton").addEventListener("click", async () => {
  if (tabId === null) return;
  try {
    await chrome.storage.session.remove(`selection:${tabId}`);
    await sendPageMessage({ type: "START_AREA_PICKER" });
    window.close();
  } catch (error) {
    $("status").textContent = `이 페이지에서는 영역을 선택할 수 없습니다: ${error.message || error}`;
  }
});

$("imagesButton").addEventListener("click", () => {
  if (tabId === null) return;
  if (!/^https?:\/\//i.test(currentTabUrl)) {
    $("status").textContent = "이 페이지에서는 이미지를 찾을 수 없습니다.";
    return;
  }
  // Register with the background before open(): open() may close the popup or never settle.
  const registration = chrome.runtime.sendMessage({ type: "OPEN_IMAGE_GALLERY", tabId, windowId, title: currentTabTitle, pageUrl: currentTabUrl });
  chrome.sidePanel.open({ windowId }).catch(() => {});
  registration.then(response => {
    $("status").textContent = response?.ok
      ? "사이드 패널에서 이미지를 모으고 있습니다."
      : `이미지 갤러리를 열 수 없습니다: ${response?.error || "알 수 없는 오류"}`;
  }).catch(error => { $("status").textContent = `이미지 갤러리를 열 수 없습니다: ${error.message || error}`; });
});

$("clearSelectionButton").addEventListener("click", async () => {
  if (tabId === null) return;
  await chrome.storage.session.remove(`selection:${tabId}`);
  selection = null;
  render();
});

$("copyDiagnosticButton").addEventListener("click", async () => {
  const button = $("copyDiagnosticButton");
  try {
    await navigator.clipboard.writeText(diagnosticReport());
    button.textContent = "복사됨";
  } catch (error) {
    $("status").textContent = `진단 내용을 복사할 수 없습니다: ${error.message || error}`;
  }
});

$("clearDiagnosticButton").addEventListener("click", async () => {
  await chrome.storage.local.remove(DIAGNOSTIC_KEY);
  diagnostic = null;
  renderDiagnostic();
});

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "MEDIA_UPDATED" && message.tabId === tabId) refresh();
  if (message?.type === "MEDIA_SELECTION_UPDATED" && message.tabId === tabId) refresh();
});

init().catch(error => { $("status").textContent = `미디어를 불러올 수 없습니다: ${error.message || error}`; });
