/* Network media detection from response headers. */
import * as MediaUtils from "../shared/media-utils.js";
import { addMedia, markActiveStream } from "./media-store.js";

function header(headers, name) {
  return headers?.find(h => h.name.toLowerCase() === name)?.value || "";
}

/** Watches GET responses for media files and manifests; segment requests only mark the active stream. */
function registerNetworkDetection() {
  chrome.webRequest.onHeadersReceived.addListener(details => {
    if (details.tabId < 0 || details.method !== "GET" || details.statusCode >= 400) return;
    const contentType = header(details.responseHeaders, "content-type");
    if (MediaUtils.isSegment(details.url, contentType)) {
      markActiveStream(details.tabId, details.url);
      return;
    }
    const type = MediaUtils.inspect(details.url, contentType);
    if (!type) return;
    const size = Number(header(details.responseHeaders, "content-length")) || 0;
    addMedia(details.tabId, {
      url: details.url,
      contentType,
      size,
      source: "network",
      frameId: details.frameId,
      frameUrl: details.documentUrl || ""
    });
  }, { urls: ["http://*/*", "https://*/*"] }, ["responseHeaders"]);
}

export { registerNetworkDetection };
