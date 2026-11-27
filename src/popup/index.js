/* Popup entry: loads the current tab's media list and wires the toolbar, filters, and diagnostics. */
import * as MediaUtils from "../shared/media-utils.js";
import { diagnosticReport, renderDiagnostic } from "./diagnostics.js";
import { render } from "./list.js";
import { sendPageMessage } from "./page.js";
import { setupReelToggle } from "./reel-toggle.js";
import { state, DIAGNOSTIC_KEY, $ } from "./state.js";

async function refresh() {
  if (state.tabId === null) return;
  const key = `media:${state.tabId}`;
  const selectionKey = `selection:${state.tabId}`;
  const [result, selectionResult] = await Promise.all([
    chrome.storage.local.get([key, DIAGNOSTIC_KEY]),
    chrome.storage.session.get(selectionKey)
  ]);
  const saved = result[key] || [];
  state.diagnostic = result[DIAGNOSTIC_KEY] || null;
  state.selection = selectionResult[selectionKey] || null;
  state.items = saved.filter(item => !MediaUtils.isSegment(item.url, item.format === "MP2T" ? "video/mp2t" : item.format === "ISO.SEGMENT" ? "video/iso.segment" : ""));
  if (state.items.length !== saved.length) {
    await chrome.storage.local.set({ [key]: state.items });
    await chrome.action.setBadgeText({ tabId: state.tabId, text: state.items.length ? String(state.items.length) : "" });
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
  state.tabId = tab.id;
  state.windowId = tab.windowId;
  state.currentTabTitle = tab.title || "";
  state.currentTabUrl = tab.url || "";
  $("pageTitle").textContent = tab.title || "제목 없는 페이지";
  try { $("pageDomain").textContent = new URL(tab.url).hostname; }
  catch { $("pageDomain").textContent = "이 페이지는 감지할 수 없습니다"; }
  await setupReelToggle();
  await refresh();
}

for (const button of document.querySelectorAll(".filter")) {
  button.addEventListener("click", () => {
    state.activeFilter = button.dataset.filter;
    for (const filter of document.querySelectorAll(".filter")) {
      const active = filter === button;
      filter.classList.toggle("active", active);
      filter.setAttribute("aria-selected", String(active));
    }
    render();
  });
}

$("clearButton").addEventListener("click", async () => {
  if (state.tabId === null) return;
  const result = await chrome.runtime.sendMessage({ type: "CLEAR_MEDIA", tabId: state.tabId });
  if (result?.ok) { state.items = []; render(); }
});

$("reloadButton").addEventListener("click", async () => {
  if (state.tabId === null) return;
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
  if (state.tabId === null) return;
  try {
    await chrome.storage.session.remove(`selection:${state.tabId}`);
    await sendPageMessage({ type: "START_AREA_PICKER" });
    window.close();
  } catch (error) {
    $("status").textContent = `이 페이지에서는 영역을 선택할 수 없습니다: ${error.message || error}`;
  }
});

$("imagesButton").addEventListener("click", () => {
  if (state.tabId === null) return;
  if (!/^https?:\/\//i.test(state.currentTabUrl)) {
    $("status").textContent = "이 페이지에서는 이미지를 찾을 수 없습니다.";
    return;
  }
  // Register with the background before open(): open() may close the popup or never settle.
  const registration = chrome.runtime.sendMessage({ type: "OPEN_IMAGE_GALLERY", tabId: state.tabId, windowId: state.windowId, title: state.currentTabTitle, pageUrl: state.currentTabUrl });
  chrome.sidePanel.open({ windowId: state.windowId }).catch(() => {});
  registration.then(response => {
    $("status").textContent = response?.ok
      ? "사이드 패널에서 이미지를 모으고 있습니다."
      : `이미지 갤러리를 열 수 없습니다: ${response?.error || "알 수 없는 오류"}`;
  }).catch(error => { $("status").textContent = `이미지 갤러리를 열 수 없습니다: ${error.message || error}`; });
});

$("clearSelectionButton").addEventListener("click", async () => {
  if (state.tabId === null) return;
  await chrome.storage.session.remove(`selection:${state.tabId}`);
  state.selection = null;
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
  state.diagnostic = null;
  renderDiagnostic();
});

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "MEDIA_UPDATED" && message.tabId === state.tabId) refresh();
  if (message?.type === "MEDIA_SELECTION_UPDATED" && message.tabId === state.tabId) refresh();
});

init().catch(error => { $("status").textContent = `미디어를 불러올 수 없습니다: ${error.message || error}`; });
