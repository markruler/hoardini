(() => {
  let scanTimer;
  let stopped = false;
  let observer;
  const listeners = new AbortController();
  const seen = new Set();
  const videoStates = new WeakMap();
  const pagePorts = new Set();
  const MAX_LINKED_MEDIA = 80;
  const MEDIA_FILE_PATTERN = /\.(mp3|m4a|aac|oga|ogg|opus|wav|flac|weba|mp4|m4v|webm|mov)(?:[?#]|$)/i;
  const MSE_CAPTURE_PORT = "MEDIA_MSE_CAPTURE";
  const CAPTURE_CHUNK_BYTES = 256 * 1024;
  const MAX_CAPTURE_QUEUE_BYTES = 192 * 1024 * 1024;
  const mseSessions = new Map();
  const mseReportedAt = new Map();
  let mseChannel = null;
  let captureRelay = null;
  let picker = null;

  function stopPicker() {
    if (!picker) return;
    picker.controller.abort();
    picker.host.remove();
    picker = null;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(scanTimer);
    observer?.disconnect();
    listeners.abort();
    stopPicker();
    for (const port of pagePorts) {
      try { port.disconnect(); } catch { /* Extension was reloaded. */ }
    }
    pagePorts.clear();
    stopCaptureRelay();
    try { mseChannel?.port1.close(); } catch { /* Already closed. */ }
    mseChannel = null;
  }

  function sendMessage(message) {
    if (stopped) return;
    try {
      return chrome.runtime.sendMessage(message).catch(error => {
        if (String(error).includes("Extension context invalidated")) stop();
      });
    } catch (error) {
      if (String(error).includes("Extension context invalidated")) stop();
    }
  }

  function absoluteUrl(value) {
    try { return new URL(value, location.href).href; }
    catch { return ""; }
  }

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
    if (stopped) return;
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

  function scan() {
    if (stopped) return;
    const items = [];
    for (const video of document.querySelectorAll("video")) sendPreview(video);
    if (stopped) return;
    for (const element of document.querySelectorAll("video, audio, source")) {
      const parent = element.closest("video, audio");
      const url = element.currentSrc || element.src || element.getAttribute("src");
      if (!url) continue;
      const absolute = absoluteUrl(url);
      if (!/^https?:\/\//i.test(absolute) || seen.has(absolute)) continue;
      seen.add(absolute);
      const video = parent?.tagName === "VIDEO" ? parent : null;
      const state = video ? stateFor(video) : null;
      items.push({
        url: absolute,
        contentType: element.getAttribute("type") || "",
        title: document.title,
        width: video?.videoWidth || 0,
        height: video?.videoHeight || 0,
        duration: video && Number.isFinite(video.duration) ? video.duration : 0,
        poster: video ? absoluteUrl(video.poster || "") : "",
        playbackId: state?.playbackId || ""
      });
    }
    items.push(...linkedMedia());
    if (items.length) return sendMessage({ type: "PAGE_MEDIA", items });
    return Promise.resolve();
  }

  /** Finds media files referenced by links or already fetched by the page (audio included). */
  function linkedMedia() {
    const items = [];
    const addUrl = value => {
      if (items.length >= MAX_LINKED_MEDIA) return;
      const absolute = absoluteUrl(value || "");
      if (!/^https?:\/\//i.test(absolute) || seen.has(absolute) || !MEDIA_FILE_PATTERN.test(absolute)) return;
      seen.add(absolute);
      items.push({ url: absolute, contentType: "", title: document.title });
    };
    for (const anchor of document.querySelectorAll("a[href]")) addUrl(anchor.getAttribute("href"));
    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      for (const entry of performance.getEntriesByType("resource")) addUrl(entry.name);
    }
    return items;
  }

  function hlsUrlsIn(value, result = new Set()) {
    if (typeof value === "string") {
      if (/^https?:\/\/.*\.m3u8(?:\?|$)/i.test(value)) result.add(value);
    } else if (Array.isArray(value)) {
      for (const entry of value) hlsUrlsIn(entry, result);
    } else if (value && typeof value === "object") {
      for (const entry of Object.values(value)) hlsUrlsIn(entry, result);
    }
    return result;
  }

  async function discoverChzzkClip() {
    const pageUrl = new URL(location.href);
    const clipId = pageUrl.hostname === "chzzk.naver.com" ? pageUrl.pathname.match(/^\/clips\/([^/]+)/i)?.[1] : null;
    if (!clipId) return;
    const detailResponse = await fetch(`https://api.chzzk.naver.com/service/v1/clips/${encodeURIComponent(clipId)}/detail`, {
      credentials: "include", cache: "no-cache"
    });
    if (!detailResponse.ok) throw new Error(`CHZZK 클립 정보를 읽지 못했습니다 (HTTP ${detailResponse.status}).`);
    const detail = (await detailResponse.json())?.content;
    if (!detail?.videoId) throw new Error("CHZZK 클립의 비디오 ID를 찾지 못했습니다.");
    const params = new URLSearchParams({
      userInteraction: "true",
      seedType: "PERSONAL",
      serviceType: "CHZZK",
      seedMediaId: detail.videoId,
      mediaType: "SHORT_FORM",
      panelType: "sdk_chzzk",
      referer: pageUrl.href,
      recType: "CHZZK",
      recId: detail.recId || JSON.stringify({ seedClipUID: clipId, fromType: "GLOBAL", listType: "RECOMMEND" }),
      enableReverse: "false",
      adAllowed: "true",
      clickNsc: "chzzk_url_clip",
      clickArea: "clip_item",
      deviceType: "html5_mo",
      profileOverride: "false"
    });
    const cardResponse = await fetch(`https://creatorhub-api.naver.com/api/v7.0/clipviewer/card?${params}`, {
      credentials: "include", cache: "no-cache"
    });
    if (!cardResponse.ok) throw new Error(`CHZZK 재생 정보를 읽지 못했습니다 (HTTP ${cardResponse.status}).`);
    const card = await cardResponse.json();
    const playback = card?.body?.card?.content?.vod?.playback;
    const urls = [...hlsUrlsIn(playback)];
    if (!urls.length) throw new Error("CHZZK 메인 클립의 HLS 주소를 찾지 못했습니다.");
    await sendMessage({
      type: "PAGE_MEDIA",
      items: urls.map(url => ({
        url,
        contentType: "application/vnd.apple.mpegurl",
        title: detail.clipTitle || document.title,
        duration: Number(detail.duration) || 0,
        primaryMedia: true
      }))
    });
  }

  function scheduleScan() {
    if (stopped) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 350);
  }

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
    tip.textContent = "비디오 영역을 클릭한 뒤 확장 팝업을 다시 여세요 · Esc 취소";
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

  function onPageFetchPort(port) {
    if (port.name !== "MEDIA_PAGE_FETCH") return;
    if (stopped) { port.disconnect(); return; }
    pagePorts.add(port);
    let current = null;
    const abortCurrent = () => {
      if (!current) return;
      current.controller.abort();
      current.ack?.reject(new Error("전송이 취소되었습니다."));
      current = null;
    };
    port.onDisconnect.addListener(() => {
      abortCurrent();
      pagePorts.delete(port);
    });
    port.onMessage.addListener(message => {
      if (message?.type === "ACK" && current?.id === message.id) {
        current.ack?.resolve();
        current.ack = null;
        return;
      }
      if (message?.type === "CANCEL" && current?.id === message.id) {
        abortCurrent();
        return;
      }
      if (message?.type !== "FETCH" || !Number.isInteger(message.id) || current) return;
      let url;
      try {
        url = new URL(message.url);
        if (!/^https?:$/.test(url.protocol)) throw new Error("HTTP(S) 주소가 아닙니다.");
      } catch {
        port.postMessage({ type: "ERROR", id: message.id });
        return;
      }
      const task = { id: message.id, controller: new AbortController(), ack: null };
      current = task;
      (async () => {
        const response = await fetch(url.href, {
          credentials: "include",
          cache: message.cache === "no-cache" ? "no-cache" : "force-cache",
          redirect: "follow",
          signal: task.controller.signal
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const reader = response.body.getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          for (let offset = 0; offset < value.length; offset += 32768) {
            const part = value.subarray(offset, offset + 32768);
            const data = btoa(String.fromCharCode(...part));
            await new Promise((resolve, reject) => {
              task.ack = { resolve, reject };
              port.postMessage({ type: "CHUNK", id: task.id, data });
            });
          }
        }
        port.postMessage({ type: "DONE", id: task.id });
      })().catch(error => {
        if (!task.controller.signal.aborted) {
          try { port.postMessage({ type: "ERROR", id: task.id, blockOrigin: error instanceof TypeError }); }
          catch { /* The page or extension was closed. */ }
        }
      }).finally(() => {
        if (current === task) current = null;
      });
    });
  }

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
    if (captureRelay || stopped) return;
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
    if (stopped || !message || typeof message.type !== "string") return;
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

  scan();
  discoverChzzkClip().catch(() => {});
  connectMseHook();
  observer = new MutationObserver(scheduleScan);
  if (stopped) return;
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "type", "poster"]
  });
  document.addEventListener("loadedmetadata", event => {
    if (event.target instanceof HTMLVideoElement) sendPreview(event.target, true);
    scheduleScan();
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("loadeddata", event => {
    if (event.target instanceof HTMLVideoElement) sendPreview(event.target, true);
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("play", event => {
    if (event.target instanceof HTMLVideoElement) {
      sendPreview(event.target, true);
      setTimeout(() => sendPreview(event.target), 1200);
    }
    scheduleScan();
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("timeupdate", event => {
    if (event.target instanceof HTMLVideoElement) sendPreview(event.target);
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("loadstart", event => {
    if (event.target instanceof HTMLVideoElement) {
      videoStates.delete(event.target);
      sendPreview(event.target, true);
    }
  }, { capture: true, signal: listeners.signal });
  chrome.runtime.onConnect.addListener(onPageFetchPort);
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "START_AREA_PICKER") {
      startPicker();
      sendResponse({ ok: true });
    } else if (message?.type === "STOP_AREA_PICKER") {
      stopPicker();
      sendResponse({ ok: true });
    } else if (message?.type === "RESCAN_MEDIA") {
      seen.clear();
      Promise.all([Promise.resolve(scan()), discoverChzzkClip()])
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
  });
})();
