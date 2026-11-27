/* One media card: thumbnail, title, details, and the download action. */
import { download, combine, record } from "./jobs.js";
import { state } from "./state.js";

function formatSize(bytes) {
  if (!bytes) return "크기 알 수 없음";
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
  return item.title || "제목 없는 미디어";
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
  tag.textContent = item.kind === "capture" ? (item.audioOnly ? "오디오 녹화" : "재생 녹화") : item.format;
  const details = document.createElement("span");
  details.textContent = item.kind === "capture" ? [
    "실시간",
    formatDuration(item.duration),
    item.height ? `${item.height}p` : "",
    "처음부터 재생"
  ].filter(Boolean).join(" · ") : [
    item.primaryMedia ? "메인 클립" : item.playbackActive ? "현재 재생 중" : "",
    formatDuration(item.duration),
    item.adaptiveMaster ? "최고 화질 자동 선택" : item.height ? `${item.height}p` : "",
    item.kind === "stream" ? item.variantCount > 1 ? `자동 선택 · 후보 ${item.variantCount}개` : "합쳐 저장" : formatSize(item.size)
  ].filter(Boolean).join(" · ");
  meta.append(tag, details);
  body.append(title, meta);
  const button = document.createElement("button");
  button.className = "media-action";
  button.type = "button";
  button.title = item.kind === "capture" ? "처음부터 재생하며 녹화" : item.downloadable ? "파일 다운로드" : "세그먼트를 합쳐 다운로드";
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
