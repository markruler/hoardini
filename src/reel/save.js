/* Save actions for the reel controller: hand videos and photos to the background service worker. */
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
    showToast("이 사진은 페이지 안에서 만든 이미지(blob)라 바로 저장할 수 없습니다.", 5000, null, anchor);
    return;
  }
  const name = suggestName({ url, source: "img" }, 0);
  showToast("사진을 저장하는 중입니다…", 3000, null, anchor);
  try {
    const response = await chrome.runtime.sendMessage({ type: "IMAGE_SAVE", url, name, title: document.title });
    if (!response?.ok) throw new Error(response?.error || "저장하지 못했습니다.");
    showToast(`사진을 저장했습니다: ${response.filename || name}`, 4000, null, anchor);
  } catch (error) {
    showToast(`사진을 저장할 수 없습니다: ${error.message || error} · 사이드 패널의 이미지 탭에서 다시 시도해 보세요.`, 7000, null, anchor);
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
      showToast("피드에서는 새로고침하면 다른 영상이 나올 수 있어, 이 영상의 고유 주소에서 저장해야 합니다. 새 탭에서 연 뒤 저장을 다시 눌러 주세요.", 12000,
        { label: "새 탭에서 영상 주소 열기", run: () => window.open(permalink, "_blank", "noopener") });
    } else {
      showToast("이 페이지는 새로고침하면 다른 영상이 나올 수 있습니다. 영상을 열어 고유 주소(/reel/…, /shorts/…)에서 저장하세요.", 6000);
    }
    return;
  }
  const capture = blob ? globalThis.HoardiniMse?.sessionFor(src) || null : null;
  if (blob && !capture) {
    showToast("아직 녹화할 재생 정보를 찾지 못했습니다. 영상이 재생된 뒤 다시 눌러 주세요.");
    return;
  }
  if (blob) showToast("저장하려면 페이지를 새로고침해 처음부터 녹화합니다…");
  try {
    const response = await chrome.runtime.sendMessage({ type: "REEL_SAVE", src, title: document.title, duration: video.duration, capture });
    if (!response?.ok) throw new Error(response?.error || "저장 작업을 등록하지 못했습니다.");
    showToast(response.panelOpened
      ? "Hoardini 저장 대기열에 추가했습니다."
      : "대기열에 추가했습니다. 툴바의 Hoardini 아이콘을 눌러 사이드 패널을 열면 시작됩니다.", 6000);
  } catch (error) {
    showToast(`저장할 수 없습니다: ${error.message || error}`, 6000);
  }
}
