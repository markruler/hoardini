/* MAIN-world MediaSource hook that copies player appends only while a capture job armed this page. */
(() => {
  const MARK = Symbol.for("media-catcher.mse-hook");
  if (typeof window === "undefined" || window[MARK]) return;
  if (typeof MediaSource === "undefined" || typeof SourceBuffer === "undefined") return;
  Object.defineProperty(window, MARK, { value: true });

  const ARM_KEY = "media-catcher:capture-arm";
  const ARM_TTL_MS = 60000;
  const MAX_PENDING_BYTES = 128 * 1024 * 1024;
  const META_INTERVAL_MS = 2000;
  const FAST_TICK_MS = 200;
  const FAST_NUDGE_AFTER_MS = 3000;
  const FAST_NUDGE_PLAY_MS = 1500;
  const FAST_FALLBACK_AFTER_MS = 20000;
  const native = {
    addSourceBuffer: MediaSource.prototype.addSourceBuffer,
    endOfStream: MediaSource.prototype.endOfStream,
    appendBuffer: SourceBuffer.prototype.appendBuffer,
    abort: SourceBuffer.prototype.abort,
    changeType: SourceBuffer.prototype.changeType,
    createObjectURL: URL.createObjectURL
  };
  const sessions = new WeakMap();
  const sessionRefs = new Map();
  const buffers = new WeakMap();
  const latestMeta = new Map();
  const pending = [];
  let pendingBytes = 0;
  let nextSessionId = 1;
  let nextBufferId = 1;
  let port = null;
  let arm = readArm();
  let capturing = Boolean(arm);
  let stateTimer = null;
  let youtubeTimer = null;
  let fastTimer = null;
  let fastState = null;

  function readArm() {
    try {
      const raw = sessionStorage.getItem(ARM_KEY);
      if (!raw) return null;
      // Keep the flag: some sites (e.g. TikTok) reload themselves right after loading, and the next load must stay armed.
      // The side panel removes it when the job ends; the TTL below bounds it otherwise.
      const value = JSON.parse(raw);
      if (typeof value?.token !== "string" || !value.token) return null;
      if (!Number.isFinite(value.createdAt) || Date.now() - value.createdAt > ARM_TTL_MS) return null;
      return {
        token: value.token,
        expectedDuration: Number(value.expectedDuration) || 0,
        mode: value.mode === "fast" ? "fast" : "realtime"
      };
    } catch {
      return null;
    }
  }

  function post(message, transfer = []) {
    if (port) {
      try {
        port.postMessage(message, transfer);
        return;
      } catch { /* The isolated content script disappeared; keep a bounded queue. */ }
    }
    if (message.type === "session") return;
    pending.push({ message, transfer });
    pendingBytes += message.bytes?.byteLength || 0;
    if (pendingBytes <= MAX_PENDING_BYTES) return;
    pending.length = 0;
    pendingBytes = 0;
    stopCapture();
    pending.push({ message: { type: "error", message: "녹화 데이터를 확장 프로그램에 전달하지 못해 대기 데이터가 너무 커졌습니다." }, transfer: [] });
  }

  function sessionFor(mediaSource) {
    let session = sessions.get(mediaSource);
    if (!session) {
      session = { id: nextSessionId++, blobUrl: "", mimeTypes: [], metaKey: "", metaAt: 0, reportedDuration: 0 };
      sessions.set(mediaSource, session);
      sessionRefs.set(session.id, typeof WeakRef === "function" ? new WeakRef(mediaSource) : { deref: () => mediaSource });
    }
    return session;
  }

  function mediaSourceDuration(session) {
    const duration = sessionRefs.get(session.id)?.deref()?.duration;
    return Number.isFinite(duration) && duration > 0 ? duration : 0;
  }

  function videoFor(session) {
    if (!session.blobUrl) return null;
    for (const video of document.querySelectorAll("video, audio")) {
      if (video.src === session.blobUrl) return video;
    }
    return null;
  }

  function reportSession(session, force = false) {
    const duration = mediaSourceDuration(session);
    const video = videoFor(session);
    const meta = {
      type: "session",
      sessionId: session.id,
      duration,
      mimeTypes: session.mimeTypes.slice(0, 8),
      blobUrl: session.blobUrl,
      width: video?.videoWidth || 0,
      height: video?.videoHeight || 0
    };
    const key = `${duration}|${meta.mimeTypes.join(",")}|${meta.blobUrl}|${meta.width}x${meta.height}`;
    const now = Date.now();
    if (!force && key === session.metaKey) return;
    // Throttle only after the duration is known so the first usable duration is never held back.
    if (!force && session.reportedDuration > 0 && now - session.metaAt < META_INTERVAL_MS) return;
    session.reportedDuration = duration;
    session.metaKey = key;
    session.metaAt = now;
    latestMeta.set(session.id, meta);
    post(meta);
  }

  function copyBytes(data) {
    if (data instanceof ArrayBuffer) return new Uint8Array(data).slice().buffer;
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer;
    return null;
  }

  function captureAppend(sourceBuffer, data) {
    const info = buffers.get(sourceBuffer);
    if (!info) return;
    reportSession(info.session);
    if (!capturing) return;
    const bytes = copyBytes(data);
    if (!bytes?.byteLength) return;
    if (!info.announced) {
      info.announced = true;
      post({ type: "buffer", bufferId: info.id, sessionId: info.session.id, mimeType: info.mimeType });
    }
    post({ type: "data", bufferId: info.id, offset: Number(sourceBuffer.timestampOffset) || 0, bytes }, [bytes]);
  }

  /** Picks the MSE-backed media element (video or audio) whose duration matches the armed capture. */
  function mainMedia() {
    let best = null;
    let bestScore = -1;
    for (const video of document.querySelectorAll("video, audio")) {
      if (!String(video.src).startsWith("blob:")) continue;
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const matches = arm?.expectedDuration ? Math.abs(duration - arm.expectedDuration) <= 2 : true;
      const score = (matches ? 1e9 : 0) + ((video.videoWidth || 0) * (video.videoHeight || 0)) + 1;
      if (score > bestScore) {
        best = video;
        bestScore = score;
      }
    }
    return best;
  }

  function bufferedEndAt(video) {
    const time = video.currentTime || 0;
    const ranges = video.buffered;
    for (let i = 0; i < (ranges?.length || 0); i++) {
      if (ranges.start(i) <= time + 0.1 && ranges.end(i) > time) return ranges.end(i);
    }
    return time;
  }

  function reportState() {
    const video = mainMedia();
    if (!video) return;
    post({
      type: "state",
      mode: arm?.mode || "realtime",
      currentTime: video.currentTime || 0,
      bufferedEnd: bufferedEndAt(video),
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      paused: video.paused,
      ended: video.ended
    });
  }

  /** Chooses the next fast-capture action from the observed main-video buffer state. */
  function decideFastStep(state, observation) {
    const { now, currentTime, duration, bufferedEnd, adShowing } = observation;
    if (adShowing) {
      state.lastGrowthAt = now;
      return { action: "ad" };
    }
    if (bufferedEnd > state.lastEnd + 0.05) {
      state.lastEnd = bufferedEnd;
      state.lastGrowthAt = now;
    }
    if (duration > 0 && bufferedEnd >= duration - 0.5) return { action: "done" };
    if (state.nudgeUntil) {
      if (now < state.nudgeUntil) return { action: "wait" };
      state.nudgeUntil = 0;
      return { action: "end-nudge" };
    }
    const stalledFor = now - state.lastGrowthAt;
    if (stalledFor >= FAST_FALLBACK_AFTER_MS) return { action: "fallback" };
    if (stalledFor >= FAST_NUDGE_AFTER_MS && now - state.lastNudgeAt >= FAST_NUDGE_AFTER_MS) {
      state.lastNudgeAt = now;
      state.nudgeUntil = now + FAST_NUDGE_PLAY_MS;
      return { action: "nudge" };
    }
    if (bufferedEnd > currentTime + 1) return { action: "seek", time: bufferedEnd - 0.5 };
    return { action: "wait" };
  }

  function youtubePlayer() {
    if (!/(^|\.)youtube\.com$/i.test(location.hostname)) return null;
    const player = document.getElementById("movie_player");
    return typeof player?.seekTo === "function" ? player : null;
  }

  function seekMain(video, time) {
    const player = youtubePlayer();
    if (player) {
      player.seekTo(time, true);
      player.pauseVideo?.();
      return;
    }
    video.currentTime = time;
    video.pause();
  }

  function pauseMain(video) {
    const player = youtubePlayer();
    if (player?.pauseVideo) player.pauseVideo();
    else video.pause();
  }

  function playMain(video) {
    const player = youtubePlayer();
    if (player?.playVideo) player.playVideo();
    else video.play()?.catch?.(() => {});
  }

  function isAdShowing(video) {
    if (youtubePlayer()?.classList?.contains("ad-showing")) return true;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    return Boolean(arm?.expectedDuration) && Math.abs(duration - arm.expectedDuration) > 2;
  }

  function stopFastLoop() {
    clearInterval(fastTimer);
    fastTimer = null;
    if (fastState?.video && fastState.restoreMuted !== undefined) fastState.video.muted = fastState.restoreMuted;
    fastState = null;
  }

  function switchToRealtime(stalled = false) {
    const video = fastState?.video || mainMedia();
    stopFastLoop();
    if (arm) arm.mode = "realtime";
    if (stalled) post({ type: "fast-stalled" });
    if (video) playMain(video);
  }

  function fastTick() {
    const video = mainMedia();
    if (!video || !fastState) return;
    fastState.video = video;
    const step = decideFastStep(fastState, {
      now: Date.now(),
      currentTime: video.currentTime || 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      bufferedEnd: bufferedEndAt(video),
      adShowing: isAdShowing(video)
    });
    if (step.action === "ad") {
      // Ads must play to finish; never skip them, only wait.
      if (video.paused) playMain(video);
    } else if (step.action === "seek") {
      seekMain(video, step.time);
    } else if (step.action === "nudge") {
      fastState.restoreMuted = video.muted;
      video.muted = true;
      playMain(video);
    } else if (step.action === "end-nudge") {
      pauseMain(video);
      if (fastState.restoreMuted !== undefined) video.muted = fastState.restoreMuted;
      fastState.restoreMuted = undefined;
    } else if (step.action === "done") {
      seekMain(video, 0);
      stopFastLoop();
      post({ type: "fast-done" });
    } else if (step.action === "fallback") {
      switchToRealtime(true);
    } else if (!video.paused) {
      pauseMain(video);
    }
  }

  function startFastLoop(from = null) {
    stopFastLoop();
    if (!capturing || arm?.mode !== "fast") return;
    fastState = { lastEnd: 0, lastGrowthAt: Date.now(), lastNudgeAt: 0, nudgeUntil: 0, restoreMuted: undefined, video: null };
    const video = mainMedia();
    if (video && Number.isFinite(from)) seekMain(video, Math.max(0, from));
    fastTimer = setInterval(() => {
      try { fastTick(); } catch { /* Keep page playback unaffected. */ }
    }, FAST_TICK_MS);
  }

  function adjustYouTube(state) {
    if (!/(^|\.)youtube\.com$/i.test(location.hostname)) return true;
    const player = document.getElementById("movie_player");
    if (typeof player?.getAvailableQualityLevels !== "function") return false;
    const levels = player.getAvailableQualityLevels().filter(level => level && level !== "auto");
    if (!levels.length) return false;
    const best = levels[0];
    if (player.getPlaybackQuality?.() !== best) {
      player.setPlaybackQualityRange?.(best, best);
      return false;
    }
    const duration = Number(player.getDuration?.()) || 0;
    const isMain = !arm?.expectedDuration || Math.abs(duration - arm.expectedDuration) <= 2;
    if (!isMain) return false;
    if (!state.rewound) {
      state.rewound = true;
      player.seekTo?.(0, true);
      if (arm?.mode === "fast") player.pauseVideo?.();
      else player.playVideo?.();
    }
    return true;
  }

  function startCaptureTimers() {
    stateTimer = setInterval(() => { try { reportState(); } catch { /* Keep page playback unaffected. */ } }, 1000);
    const youtubeState = { rewound: false, startedAt: Date.now() };
    youtubeTimer = setInterval(() => {
      let done = false;
      try { done = adjustYouTube(youtubeState); } catch { done = false; }
      if (done || Date.now() - youtubeState.startedAt > 60000) {
        clearInterval(youtubeTimer);
        youtubeTimer = null;
        startFastLoop();
      }
    }, 500);
  }

  function stopCapture() {
    stopFastLoop();
    capturing = false;
    arm = null;
    clearInterval(stateTimer);
    clearInterval(youtubeTimer);
    stateTimer = null;
    youtubeTimer = null;
  }

  function attachPort(nextPort) {
    try { port?.close(); } catch { /* An older content script was already gone. */ }
    port = nextPort;
    port.onmessage = event => {
      const control = event.data;
      if (control?.type === "stop") {
        stopCapture();
        pending.length = 0;
        pendingBytes = 0;
      } else if (control?.type === "mode" && control.mode === "realtime") {
        switchToRealtime();
      } else if (control?.type === "resume" && capturing && arm) {
        arm.mode = "fast";
        startFastLoop(Number(control.from));
      }
    };
    for (const meta of latestMeta.values()) port.postMessage(meta);
    if (arm) port.postMessage({ type: "armed", token: arm.token, expectedDuration: arm.expectedDuration });
    while (pending.length) {
      const { message, transfer } = pending.shift();
      port.postMessage(message, transfer);
    }
    pendingBytes = 0;
  }

  MediaSource.prototype.addSourceBuffer = function addSourceBuffer(mimeType) {
    const sourceBuffer = native.addSourceBuffer.apply(this, arguments);
    try {
      const session = sessionFor(this);
      session.mimeTypes.push(String(mimeType));
      buffers.set(sourceBuffer, { id: nextBufferId++, session, mimeType: String(mimeType), announced: false });
      reportSession(session, true);
    } catch { /* Never interfere with the page player. */ }
    return sourceBuffer;
  };

  SourceBuffer.prototype.appendBuffer = function appendBuffer(data) {
    try { captureAppend(this, data); } catch { /* Never interfere with the page player. */ }
    return native.appendBuffer.apply(this, arguments);
  };

  function captureReset(sourceBuffer, mimeType = "") {
    const info = buffers.get(sourceBuffer);
    if (!info) return;
    if (mimeType) info.mimeType = String(mimeType);
    // abort()/changeType() discard a partially appended element, so the next append restarts at an element boundary.
    if (capturing && info.announced) post({ type: "reset", bufferId: info.id, mimeType: info.mimeType });
  }

  if (native.abort) {
    SourceBuffer.prototype.abort = function abort() {
      try { captureReset(this); } catch { /* Never interfere with the page player. */ }
      return native.abort.apply(this, arguments);
    };
  }

  if (native.changeType) {
    SourceBuffer.prototype.changeType = function changeType(mimeType) {
      try { captureReset(this, mimeType); } catch { /* Never interfere with the page player. */ }
      return native.changeType.apply(this, arguments);
    };
  }

  MediaSource.prototype.endOfStream = function endOfStream() {
    const result = native.endOfStream.apply(this, arguments);
    try {
      // The native call can turn an unknown (Infinity) duration into the buffered end, so report afterwards.
      const session = sessions.get(this);
      if (session) reportSession(session, true);
      if (session && capturing) post({ type: "end", sessionId: session.id });
    } catch { /* Never interfere with the page player. */ }
    return result;
  };

  URL.createObjectURL = function createObjectURL(object) {
    const url = native.createObjectURL.apply(this, arguments);
    try {
      if (object instanceof MediaSource) sessionFor(object).blobUrl = url;
    } catch { /* Never interfere with the page. */ }
    return url;
  };

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    if (event.data?.mediaCatcher !== "mse-port" || !event.ports?.[0]) return;
    attachPort(event.ports[0]);
  });

  if (capturing) startCaptureTimers();
})();
