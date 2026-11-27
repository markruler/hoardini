/* Background service worker entry: media detection, the job queue, downloads, and tab cleanup. */
import "./i18n.js";
import { loadLanguage, watchLanguage } from "../shared/i18n/settings.js";
import { forgetTab, keyFor, selectionKeyFor } from "./media-store.js";
import { registerMessages } from "./messages.js";
import { registerNetworkDetection } from "./network.js";

// Error messages returned to pages follow the saved language; listeners must still register synchronously.
loadLanguage();
watchLanguage(() => {});
registerNetworkDetection();
registerMessages();

chrome.tabs.onRemoved.addListener(tabId => {
  forgetTab(tabId);
  chrome.storage.local.remove(keyFor(tabId)).catch(() => {});
  chrome.storage.session.remove(selectionKeyFor(tabId)).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  forgetTab(tabId);
  chrome.storage.local.remove(keyFor(tabId)).catch(() => {});
  chrome.storage.session.remove(selectionKeyFor(tabId)).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
});
