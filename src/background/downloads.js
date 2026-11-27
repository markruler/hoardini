/* Photo downloads through chrome.downloads, reported only after Chrome finishes or interrupts them. */
import { t } from "../shared/i18n/index.js";
import * as MediaUtils from "../shared/media-utils.js";

const IMAGE_DOWNLOAD_TIMEOUT_MS = 60000;
const DOWNLOAD_ERRORS = {
  SERVER_FORBIDDEN: "background.download.forbidden",
  SERVER_UNAUTHORIZED: "background.download.unauthorized",
  SERVER_BAD_CONTENT: "background.download.badContent",
  NETWORK_FAILED: "background.download.networkFailed",
  FILE_NO_SPACE: "background.download.noSpace",
  USER_CANCELED: "background.download.canceled"
};

/** Translates a chrome.downloads interruption code into a user-facing message. */
function downloadError(code) {
  return DOWNLOAD_ERRORS[code] ? t(DOWNLOAD_ERRORS[code]) : t("background.download.interrupted", { code: code || t("background.download.unknownCode") });
}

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
      else if (delta.state.current === "interrupted") finish({ ok: false, error: downloadError(delta.error?.current) });
    };
    const timer = setTimeout(() => finish({ ok: true, pending: true }), IMAGE_DOWNLOAD_TIMEOUT_MS);
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id }).then(([item]) => {
      if (item?.state === "complete") finish({ ok: true });
      else if (item?.state === "interrupted") finish({ ok: false, error: downloadError(item.error) });
    }).catch(() => {});
  });
}

/** Saves one photo from the reel controller's photo button under Hoardini/<page title>/. */
async function saveImage(message, sender) {
  const url = String(message.url || "");
  if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) throw new Error(t("background.image.invalidUrl"));
  const folder = MediaUtils.cleanName(message.title || sender.tab?.title || "images", "images");
  const name = MediaUtils.cleanName(message.name || "image", "image");
  const filename = `Hoardini/${folder}/${name}`;
  const id = await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  const result = await waitForDownload(id);
  if (!result.ok) throw new Error(result.error);
  return { id, filename: name };
}

export { saveImage };
