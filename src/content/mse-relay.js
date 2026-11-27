/* MSE relay: reports hook sessions and forwards armed capture data from the MAIN-world hook to the side panel. */
import { lifecycle, onStop, stop, sendMessage } from "./runtime.js";
import { frameFor } from "./preview.js";

const MSE_CAPTURE_PORT = "MEDIA_MSE_CAPTURE";
const CAPTURE_CHUNK_BYTES = 256 * 1024;
const MAX_CAPTURE_QUEUE_BYTES = 192 * 1024 * 1024;
const mseSessions = new Map();
const mseReportedAt = new Map();
let mseChannel = null;
let captureRelay = null;

onStop(() => {
  stopCaptureRelay();
  try { mseChannel?.port1.close(); } catch { /* Already closed. */ }
  mseChannel = null;
});

function bytesToBase64(bytes) {
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + 32768)));
  }
  return btoa(parts.join(""));
}

function videoForBlob(blobUrl) {
  if (!blobUrl) return null;
  return [...document.querySelectorAll("video, audio")].find(media => media.src === blobUrl) || null;
}

function reportMseSession(meta) {
  const hasVideo = meta.mimeTypes?.some(type => /^video\//i.test(type));
  const hasAudio = meta.mimeTypes?.some(type => /^audio\//i.test(type));
  if ((!hasVideo && !hasAudio) || !Number.isFinite(meta.duration) || meta.duration <= 0) return;
  const now = Date.now();
  if (now - (mseReportedAt.get(meta.sessionId) || 0) < 5000) return;
  mseReportedAt.set(meta.sessionId, now);
  const element = videoForBlob(meta.blobUrl);
  const video = element?.tagName === "VIDEO" ? element : null;
  sendMessage({
    type: "MSE_MEDIA",
    item: {
      captureId: String(meta.sessionId),
      title: document.title,
      duration: meta.duration,
      width: meta.width || video?.videoWidth || 0,
      height: meta.height || video?.videoHeight || 0,
      thumbnail: video ? frameFor(video) : "",
      audioOnly: !hasVideo
    }
  });
}

function stopCaptureRelay(notifyHook = true) {
  const relay = captureRelay;
  if (!relay) return;
  captureRelay = null;
  try { relay.port.disconnect(); } catch { /* The side panel is already gone. */ }
  if (notifyHook) {
    try { mseChannel?.port1.postMessage({ type: "stop" }); } catch { /* The hook is gone. */ }
  }
}

function pumpCaptureRelay() {
  const relay = captureRelay;
  if (!relay?.ready || relay.waiting) return;
  let next = relay.state;
  if (next) relay.state = null;
  else next = relay.queue.shift();
  if (!next) return;
  let message = next;
  if (next.bytes) {
    relay.queuedBytes -= next.bytes.length;
    message = { ...next.message, data: bytesToBase64(next.bytes) };
  }
  if (message.type === "state") message = { ...message, queuedBytes: relay.queuedBytes };
  relay.waiting = true;
  try { relay.port.postMessage(message); }
  catch { stopCaptureRelay(); }
}

function enqueueCaptureMessage(message) {
  const relay = captureRelay;
  if (!relay) return;
  if (message.type === "state") {
    relay.state = message;
  } else if (message.type === "data" && message.bytes) {
    const bytes = new Uint8Array(message.bytes);
    for (let offset = 0; offset < bytes.length; offset += CAPTURE_CHUNK_BYTES) {
      const part = bytes.subarray(offset, offset + CAPTURE_CHUNK_BYTES);
      relay.queue.push({ message: { type: "data", bufferId: message.bufferId, offset: message.offset }, bytes: part });
      relay.queuedBytes += part.length;
    }
    if (relay.queuedBytes > MAX_CAPTURE_QUEUE_BYTES) {
      relay.queue.length = 0;
      relay.queuedBytes = 0;
      relay.queue.push({ type: "error", message: "녹화 데이터가 사이드 패널로 전달되는 속도보다 빠르게 쌓였습니다. 배속을 낮춰 다시 시도하세요." });
      try { mseChannel?.port1.postMessage({ type: "stop" }); } catch { /* The hook is gone. */ }
    }
  } else {
    relay.queue.push(message);
  }
  pumpCaptureRelay();
}

function startCaptureRelay(armed) {
  if (captureRelay || lifecycle.stopped) return;
  let port;
  try { port = chrome.runtime.connect({ name: MSE_CAPTURE_PORT }); }
  catch (error) {
    if (String(error).includes("Extension context invalidated")) stop();
    return;
  }
  const relay = { port, queue: [], queuedBytes: 0, state: null, waiting: false, ready: false };
  captureRelay = relay;
  port.onMessage.addListener(message => {
    if (captureRelay !== relay) return;
    if (message?.type === "ack") {
      relay.waiting = false;
      pumpCaptureRelay();
    } else if (message?.type === "ready") {
      relay.ready = true;
      pumpCaptureRelay();
    } else if (message?.type === "stop") {
      stopCaptureRelay();
    } else if (message?.type === "mode" || message?.type === "resume") {
      const control = message.type === "mode"
        ? { type: "mode", mode: message.mode === "realtime" ? "realtime" : "fast" }
        : { type: "resume", from: Number(message.from) || 0 };
      try { mseChannel?.port1.postMessage(control); } catch { /* The hook is gone. */ }
    }
  });
  port.onDisconnect.addListener(() => {
    if (captureRelay === relay) stopCaptureRelay();
  });
  for (const meta of mseSessions.values()) relay.queue.push(meta);
  port.postMessage({ type: "hello", token: armed.token, expectedDuration: armed.expectedDuration });
}

function onHookMessage(message) {
  if (lifecycle.stopped || !message || typeof message.type !== "string") return;
  if (message.type === "session") {
    mseSessions.set(message.sessionId, message);
    reportMseSession(message);
    if (captureRelay) enqueueCaptureMessage(message);
  } else if (message.type === "armed") {
    startCaptureRelay(message);
  } else if (["buffer", "data", "reset", "state", "end", "error", "fast-done", "fast-stalled"].includes(message.type)) {
    enqueueCaptureMessage(message);
  }
}

// Shared with reel-controller.js: content scripts of one extension share this isolated world in a frame.
globalThis.HoardiniMse = Object.freeze({
  /** Returns capture details for the MSE session playing `blobUrl`, or null when no session is known yet. */
  sessionFor(blobUrl) {
    for (const meta of mseSessions.values()) {
      if (meta.blobUrl !== blobUrl || !(meta.duration > 0)) continue;
      const audioOnly = !meta.mimeTypes?.some(type => /^video\//i.test(type));
      return { captureId: String(meta.sessionId), duration: meta.duration, audioOnly };
    }
    return null;
  }
});

function connectMseHook() {
  if (typeof MessageChannel === "undefined" || typeof window === "undefined") return;
  mseChannel = new MessageChannel();
  mseChannel.port1.onmessage = event => onHookMessage(event.data);
  window.postMessage({ mediaCatcher: "mse-port" }, "/", [mseChannel.port2]);
}

export { connectMseHook };
