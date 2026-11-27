/* Area picker overlay: the user clicks a page region and its media is reported as the selection. */
import { t } from "../shared/i18n/index.js";
import { onStop, sendMessage, absoluteUrl } from "./runtime.js";
import { stateFor, sendPreview } from "./preview.js";

let picker = null;

function stopPicker() {
  if (!picker) return;
  picker.controller.abort();
  picker.host.remove();
  picker = null;
}

onStop(stopPicker);

function mediaIn(element) {
  const media = [];
  if (element.matches?.("video, audio")) media.push(element);
  media.push(...element.querySelectorAll?.("video, audio") || []);
  return [...new Set(media)];
}

function startPicker() {
  stopPicker();
  const controller = new AbortController();
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
  const shadow = host.attachShadow({ mode: "closed" });
  const box = document.createElement("div");
  box.style.cssText = "display:none;position:fixed;border:3px solid #9b7cff;background:#8b6cff24;box-sizing:border-box;border-radius:5px;box-shadow:0 0 0 1px #fff8,0 6px 24px #0008";
  const tip = document.createElement("div");
  tip.textContent = t("content.picker.tip");
  tip.style.cssText = "position:fixed;left:50%;top:16px;transform:translateX(-50%);max-width:calc(100vw - 32px);padding:10px 14px;border-radius:9px;background:#17131fee;color:#fff;font:600 13px/1.3 system-ui,sans-serif;box-shadow:0 6px 24px #0008;white-space:nowrap";
  shadow.append(box, tip);
  document.documentElement.append(host);
  picker = { controller, host, box, hovered: null };

  document.addEventListener("pointermove", event => {
    if (!picker || event.target === document.documentElement) return;
    picker.hovered = event.target;
    const rect = event.target.getBoundingClientRect();
    Object.assign(box.style, {
      display: "block",
      left: `${Math.max(0, rect.left)}px`,
      top: `${Math.max(0, rect.top)}px`,
      width: `${Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left))}px`,
      height: `${Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top))}px`
    });
  }, { capture: true, signal: controller.signal });

  document.addEventListener("click", event => {
    if (!picker) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const selected = picker.hovered || event.target;
    const media = mediaIn(selected);
    const sourceUrls = new Set();
    const playbackIds = new Set();
    const frames = [];
    if (selected.matches?.("iframe")) frames.push(selected);
    frames.push(...selected.querySelectorAll?.("iframe") || []);
    const frameUrls = [...new Set(frames.map(frame => absoluteUrl(frame.src || "")).filter(url => /^https?:\/\//i.test(url)))];
    for (const element of media) {
      for (const value of [element.currentSrc, element.src, ...[...element.querySelectorAll("source")].map(source => source.src)]) {
        const url = absoluteUrl(value || "");
        if (/^https?:\/\//i.test(url)) sourceUrls.add(url);
      }
      if (element instanceof HTMLVideoElement) {
        const state = stateFor(element);
        playbackIds.add(state.playbackId);
        sendPreview(element, true);
      }
    }
    stopPicker();
    sendMessage({
      type: "AREA_MEDIA_SELECTED",
      selection: { sourceUrls: [...sourceUrls], playbackIds: [...playbackIds], frameUrls, mediaCount: media.length }
    });
  }, { capture: true, signal: controller.signal });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    stopPicker();
  }, { capture: true, signal: controller.signal });
}

export { startPicker, stopPicker };
