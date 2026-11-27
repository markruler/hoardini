/* Save actions for the reel controller: hand videos and photos to the background service worker. */
import { t } from "../shared/i18n/index.js";
import { bestSrcsetCandidate, suggestName } from "../shared/image-scan.js";
import { hasStableVideoUrl } from "./model.js";
import { findPermalink } from "./page.js";

/** Downloads the highest-resolution source of the hovered photo through the browser's download manager. */
export async function savePhotoImage(image, showToast) {
  if (!image) return;
  const best = bestSrcsetCandidate(image.getAttribute("srcset"), document.baseURI);
  const url = best?.url || image.currentSrc || image.src || "";
  const anchor = image.getBoundingClientRect();
  if (!/^(https?:|data:image\/)/i.test(url)) {
    showToast(t("reel.photo.blob"), 5000, null, anchor);
    return;
  }
  const name = suggestName({ url, source: "img" }, 0);
  showToast(t("reel.photo.saving"), 3000, null, anchor);
  try {
    const response = await chrome.runtime.sendMessage({ type: "IMAGE_SAVE", url, name, title: document.title });
    if (!response?.ok) throw new Error(response?.error || t("reel.photo.failedGeneric"));
    showToast(t("reel.photo.saved", { name: response.filename || name }), 4000, null, anchor);
  } catch (error) {
    showToast(t("reel.photo.failed", { error: error.message || error }), 7000, null, anchor);
  }
}

/** Queues the active video: direct URLs download, blob: sources become playback capture jobs. */
export async function saveVideo(video, showToast) {
  if (!video) return;
  const src = video.currentSrc || video.src || "";
  const blob = src.startsWith("blob:");
  if (blob && !hasStableVideoUrl(location.href)) {
    const permalink = findPermalink(video);
    if (permalink) {
      showToast(t("reel.video.feedPermalink"), 12000,
        { label: t("reel.video.openPermalink"), run: () => window.open(permalink, "_blank", "noopener") });
    } else {
      showToast(t("reel.video.feedNoPermalink"), 6000);
    }
    return;
  }
  const capture = blob ? globalThis.HoardiniMse?.sessionFor(src) || null : null;
  if (blob && !capture) {
    showToast(t("reel.video.noSession"));
    return;
  }
  if (blob) showToast(t("reel.video.reloading"));
  try {
    const response = await chrome.runtime.sendMessage({ type: "REEL_SAVE", src, title: document.title, duration: video.duration, capture });
    if (!response?.ok) throw new Error(response?.error || t("reel.video.enqueueFailed"));
    showToast(t(response.panelOpened ? "reel.video.queued" : "reel.video.queuedPanelClosed"), 6000);
  } catch (error) {
    showToast(t("reel.video.failed", { error: error.message || error }), 6000);
  }
}
