/* Messages to the page's content script, reinjecting it after an extension reload. */
import { state } from "./state.js";

async function sendPageMessage(message) {
  try {
    const response = await chrome.tabs.sendMessage(state.tabId, message);
    if (response?.ok) return response;
    if (response?.error) throw new Error(response.error);
  } catch (error) {
    if (!/^https?:\/\//i.test(state.currentTabUrl)) throw error;
  }

  if (!/^https?:\/\//i.test(state.currentTabUrl)) throw new Error("이 페이지에는 미디어 스캐너를 설치할 수 없습니다.");
  try {
    await chrome.scripting.executeScript({ target: { tabId: state.tabId, allFrames: true }, files: ["generated/content.js"] });
  } catch (error) {
    throw new Error(`페이지에 미디어 스캐너를 다시 연결할 수 없습니다: ${error.message || error}`);
  }
  const response = await chrome.tabs.sendMessage(state.tabId, message);
  if (!response?.ok) throw new Error(response?.error || "페이지의 미디어 스캐너가 응답하지 않습니다.");
  return response;
}

export { sendPageMessage };
