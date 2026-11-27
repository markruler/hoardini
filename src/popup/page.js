/* Messages to the page's content script, reinjecting it after an extension reload. */
import { t } from "../shared/i18n/index.js";
import { state } from "./state.js";

async function sendPageMessage(message) {
  try {
    const response = await chrome.tabs.sendMessage(state.tabId, message);
    if (response?.ok) return response;
    if (response?.error) throw new Error(response.error);
  } catch (error) {
    if (!/^https?:\/\//i.test(state.currentTabUrl)) throw error;
  }

  if (!/^https?:\/\//i.test(state.currentTabUrl)) throw new Error(t("popup.scanner.unsupported"));
  try {
    await chrome.scripting.executeScript({ target: { tabId: state.tabId, allFrames: true }, files: ["generated/content.js"] });
  } catch (error) {
    throw new Error(t("popup.scanner.reconnectFailed", { error: error.message || error }));
  }
  const response = await chrome.tabs.sendMessage(state.tabId, message);
  if (!response?.ok) throw new Error(response?.error || t("popup.scanner.noResponse"));
  return response;
}

export { sendPageMessage };
