/* Photo downloads through chrome.downloads, reported only after Chrome finishes or interrupts them. */
import * as MediaUtils from "../shared/media-utils.js";

const IMAGE_DOWNLOAD_TIMEOUT_MS = 60000;
const DOWNLOAD_ERRORS = {
  SERVER_FORBIDDEN: "서버가 요청을 거부했습니다 (403).",
  SERVER_UNAUTHORIZED: "로그인이 필요한 이미지입니다.",
  SERVER_BAD_CONTENT: "서버가 이미지를 찾지 못했습니다.",
  NETWORK_FAILED: "네트워크 오류로 받지 못했습니다.",
  FILE_NO_SPACE: "저장 공간이 부족합니다.",
  USER_CANCELED: "다운로드가 취소되었습니다."
};

/** Waits until a chrome.downloads item completes or is interrupted, so the caller can report the real result. */
function waitForDownload(id) {
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(listener);
      resolve(result);
    };
    const listener = delta => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === "complete") finish({ ok: true });
      else if (delta.state.current === "interrupted") finish({ ok: false, error: DOWNLOAD_ERRORS[delta.error?.current] || `다운로드가 중단되었습니다 (${delta.error?.current || "알 수 없음"}).` });
    };
    const timer = setTimeout(() => finish({ ok: true, pending: true }), IMAGE_DOWNLOAD_TIMEOUT_MS);
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id }).then(([item]) => {
      if (item?.state === "complete") finish({ ok: true });
      else if (item?.state === "interrupted") finish({ ok: false, error: DOWNLOAD_ERRORS[item.error] || `다운로드가 중단되었습니다 (${item.error}).` });
    }).catch(() => {});
  });
}

/** Saves one photo from the reel controller's photo button under Hoardini/<page title>/. */
async function saveImage(message, sender) {
  const url = String(message.url || "");
  if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) throw new Error("저장할 수 없는 이미지 주소입니다.");
  const folder = MediaUtils.cleanName(message.title || sender.tab?.title || "images", "images");
  const name = MediaUtils.cleanName(message.name || "image", "image");
  const filename = `Hoardini/${folder}/${name}`;
  const id = await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  const result = await waitForDownload(id);
  if (!result.ok) throw new Error(result.error);
  return { id, filename: name };
}

export { saveImage };
