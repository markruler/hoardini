/* Popup entry: loads the current tab's media list and wires the toolbar, filters, and diagnostics. */
import "./i18n.js";
import * as MediaUtils from "../shared/media-utils.js";
import { applyTranslations, bindLanguagePicker } from "../shared/i18n/dom.js";
import { t } from "../shared/i18n/index.js";
import { loadLanguage, watchLanguage } from "../shared/i18n/settings.js";
import { diagnosticReport, renderDiagnostic } from "./diagnostics.js";
import { render } from "./list.js";
import { sendPageMessage } from "./page.js";
import { setupReelToggle, refreshReelToggle } from "./reel-toggle.js";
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

/** Applies the saved language and re-renders every translated part when it changes elsewhere. */
async function setupLanguage() {
  const setting = await loadLanguage();
  applyTranslations();
  const picker = bindLanguagePicker($("languageSelect"), setting);
  watchLanguage(next => {
    applyTranslations();
    picker.render(next);
    refreshReelToggle();
    renderDiagnostic();
    render();
  });
}

async function init() {
  await setupLanguage();
  $("pageTitle").textContent = t("popup.page.checking");
  $("pageDomain").textContent = t("popup.page.detecting");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    $("pageTitle").textContent = t("popup.page.noTab");
    $("pageDomain").textContent = t("popup.page.noTabHint");
    render();
    return;
  }
  state.tabId = tab.id;
  state.windowId = tab.windowId;
  state.currentTabTitle = tab.title || "";
  state.currentTabUrl = tab.url || "";
  $("pageTitle").textContent = tab.title || t("popup.page.untitled");
  try { $("pageDomain").textContent = new URL(tab.url).hostname; }
  catch { $("pageDomain").textContent = t("popup.page.undetectable"); }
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
  button.disabled = true;
  button.textContent = t("popup.actions.reloading");
  $("status").textContent = "";
  try {
    await sendPageMessage({ type: "RESCAN_MEDIA" });
    await refresh();
    $("status").textContent = t("popup.status.rescanned");
  } catch (error) {
    $("status").textContent = t("popup.status.rescanFailed", { error: error.message || error });
  } finally {
    button.disabled = false;
    button.textContent = t("popup.actions.reload");
  }
});

$("selectAreaButton").addEventListener("click", async () => {
  if (state.tabId === null) return;
  try {
    await chrome.storage.session.remove(`selection:${state.tabId}`);
    await sendPageMessage({ type: "START_AREA_PICKER" });
    window.close();
  } catch (error) {
    $("status").textContent = t("popup.status.areaFailed", { error: error.message || error });
  }
});

$("imagesButton").addEventListener("click", () => {
  if (state.tabId === null) return;
  if (!/^https?:\/\//i.test(state.currentTabUrl)) {
    $("status").textContent = t("popup.status.noImages");
    return;
  }
  // Register with the background before open(): open() may close the popup or never settle.
  const registration = chrome.runtime.sendMessage({ type: "OPEN_IMAGE_GALLERY", tabId: state.tabId, windowId: state.windowId, title: state.currentTabTitle, pageUrl: state.currentTabUrl });
  chrome.sidePanel.open({ windowId: state.windowId }).catch(() => {});
  registration.then(response => {
    $("status").textContent = response?.ok
      ? t("popup.status.galleryOpening")
      : t("popup.status.galleryFailed", { error: response?.error || t("popup.status.unknownError") });
  }).catch(error => { $("status").textContent = t("popup.status.galleryFailed", { error: error.message || error }); });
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
    button.textContent = t("popup.diagnostic.copied");
  } catch (error) {
    $("status").textContent = t("popup.status.copyDiagnosticFailed", { error: error.message || error });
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

init().catch(error => { $("status").textContent = t("popup.status.loadFailed", { error: error.message || error }); });
