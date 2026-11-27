/* One media card: thumbnail, title, details, and the download action. */
import { t } from "../shared/i18n/index.js";
import { download, combine, record } from "./jobs.js";
import { state } from "./state.js";

function formatSize(bytes) {
  if (!bytes) return t("popup.card.unknownSize");
  const unit = bytes >= 1024 * 1024 ? "MB" : "KB";
  const value = unit === "MB" ? bytes / 1048576 : bytes / 1024;
  return `${value.toFixed(1)} ${unit}`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 1) return "";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function displayTitle(item) {
  if (state.currentTabTitle) return state.currentTabTitle;
  if (item.title && item.title !== "Untitled media") return item.title;
  try {
    const path = decodeURIComponent(new URL(item.url).pathname.split("/").pop() || "");
    if (path && path.length > 2 && path.length < 90 && !/^[a-f0-9]{24,}$/i.test(path)) return path;
  } catch { /* fall back to page title */ }
  return item.title || t("popup.card.untitled");
}

function playbackLabel(item) {
  if (item.primaryMedia) return t("popup.card.mainClip");
  return item.playbackActive ? t("popup.card.playing") : "";
}

function qualityLabel(item) {
  if (item.adaptiveMaster) return t("popup.card.bestQuality");
  return item.height ? `${item.height}p` : "";
}

function sizeLabel(item) {
  if (item.kind !== "stream") return formatSize(item.size);
  return item.variantCount > 1 ? t("popup.card.autoCandidates", { count: item.variantCount }) : t("popup.card.merge");
}

function actionKey(item) {
  if (item.kind === "capture") return "popup.card.captureAction";
  return item.downloadable ? "popup.card.downloadAction" : "popup.card.mergeAction";
}

function createCard(item) {
  const card = document.createElement("article");
  card.className = `media-card ${item.kind}`;
  const thumb = document.createElement("div");
  thumb.className = "media-thumb";
  thumb.textContent = { audio: "♫", stream: "≋", capture: "●" }[item.kind] || "▶";
  if (item.thumbnail && (/^data:image\/jpeg;base64,/i.test(item.thumbnail) || /^https?:\/\//i.test(item.thumbnail))) {
    const image = document.createElement("img");
    image.src = item.thumbnail;
    image.alt = "";
    image.onload = () => thumb.classList.add("has-image");
    image.onerror = () => image.remove();
    thumb.append(image);
  }
  const body = document.createElement("div");
  body.className = "media-body";
  const title = document.createElement("div");
  title.className = "media-title";
  title.title = item.url;
  title.textContent = displayTitle(item);
  const meta = document.createElement("div");
  meta.className = "media-meta";
  const tag = document.createElement("span");
  tag.className = "media-tag";
  tag.textContent = item.kind === "capture" ? t(item.audioOnly ? "popup.card.audioCapture" : "popup.card.playbackCapture") : item.format;
  const details = document.createElement("span");
  details.textContent = item.kind === "capture" ? [
    t("popup.card.realtime"),
    formatDuration(item.duration),
    item.height ? `${item.height}p` : "",
    t("popup.card.fromStart")
  ].filter(Boolean).join(" · ") : [
    playbackLabel(item),
    formatDuration(item.duration),
    qualityLabel(item),
    sizeLabel(item)
  ].filter(Boolean).join(" · ");
  meta.append(tag, details);
  body.append(title, meta);
  const button = document.createElement("button");
  button.className = "media-action";
  button.type = "button";
  button.title = t(actionKey(item));
  button.setAttribute("aria-label", button.title);
  button.textContent = "↓";
  button.addEventListener("click", () => {
    if (item.kind === "capture") record(item);
    else if (item.downloadable) download(item);
    else combine(item);
  });
  card.append(thumb, body, button);
  return card;
}

export { createCard };
