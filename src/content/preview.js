/* Video preview frames and per-video playback identities sent to the background for popup thumbnails. */
import { lifecycle, sendMessage, absoluteUrl } from "./runtime.js";

const videoStates = new WeakMap();

function stateFor(video) {
  const source = video.currentSrc || video.src || video.querySelector("source")?.src || "";
  let state = videoStates.get(video);
  if (!state || state.source !== source) {
    state = { source, playbackId: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, framesSent: 0, lastSent: "", lastCaptureAt: 0 };
    videoStates.set(video, state);
  }
  return state;
}

function frameFor(video) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return "";
  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = Math.max(68, Math.min(144, Math.round(192 * video.videoHeight / video.videoWidth)));
  try {
    canvas.getContext("2d", { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.62);
  } catch { return ""; } // Cross-origin video may taint the canvas.
}

function sendPreview(video, force = false) {
  if (lifecycle.stopped) return;
  const state = stateFor(video);
  const now = Date.now();
  if (!force && now - state.lastCaptureAt < 1600) return;
  state.lastCaptureAt = now;
  if (state.framesSent >= 2 && !force) return;
  const poster = absoluteUrl(video.poster || video.getAttribute("poster") || "");
  const thumbnail = frameFor(video);
  const image = thumbnail || (/^https?:\/\//i.test(poster) ? poster : "");
  if (!image || (image === state.lastSent && !force)) return;
  const rect = video.getBoundingClientRect();
  const visibleArea = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)) *
    Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
  state.lastSent = image;
  if (thumbnail) state.framesSent++;
  sendMessage({
    type: "VIDEO_PREVIEW",
    preview: {
      image,
      sourceUrl: absoluteUrl(state.source),
      playbackId: state.playbackId,
      playing: !video.paused && !video.ended,
      visibleArea,
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      capturedAt: now
    }
  });
}

/** Forgets a video's playback identity when it starts loading a new source. */
function forgetVideo(video) {
  videoStates.delete(video);
}

export { stateFor, frameFor, sendPreview, forgetVideo };
