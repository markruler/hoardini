/* Short-form video controller overlay for Shorts, Reels, and TikTok; runs as an isolated top-frame content script. */
var HoardiniReel = globalThis.HoardiniReel || (() => {
  const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];
  const FRAME_SECONDS = 1 / 30;
  const SEEK_SECONDS = 5;
  const MIN_VISIBLE_RATIO = 0.5;
  const SITE_GUARD_MS = 800;
  const AUTOPLAY_GUARD_MS = 400;
  const SETTINGS_KEY = "settings:reelController";
  const PLAYBACK_KEY = "settings:reelPlayback";
  const SITES = ["youtube", "instagram", "tiktok", "facebook"];
  // Physical key codes keep shortcuts working while a Korean IME is active (event.key would be "ㅏ" for K).
  const SHORTCUTS = {
    KeyK: "toggle", ArrowLeft: "back", ArrowRight: "forward", Comma: "frameBack", Period: "frameForward",
    BracketLeft: "slower", BracketRight: "faster", KeyM: "mute", KeyL: "loop", KeyP: "pip"
  };

  /** Returns the supported site name for a URL, or null when the controller should stay off. */
  function siteOf(href) {
    let url;
    try { url = new URL(href); } catch { return null; }
    const host = url.hostname.toLowerCase();
    if (/(^|\.)youtube\.com$/.test(host)) return url.pathname.startsWith("/shorts/") ? "youtube" : null;
    if (/(^|\.)instagram\.com$/.test(host)) return "instagram";
    if (/(^|\.)tiktok\.com$/.test(host)) return "tiktok";
    if (/(^|\.)facebook\.com$/.test(host)) {
      const reel = /^\/(reel|reels)\//.test(url.pathname);
      const watch = url.pathname.startsWith("/watch") && url.searchParams.has("v");
      return reel || watch ? "facebook" : null;
    }
    return null;
  }

  /** Returns whether the page URL identifies one video, so reloading it for playback capture shows the same video. */
  function hasStableVideoUrl(href) {
    try {
      const url = new URL(href);
      return /^\/(shorts|reel|reels|p|tv)\/[^/]+/.test(url.pathname) ||
        /\/video\/\d+/.test(url.pathname) ||
        (url.pathname.startsWith("/watch") && url.searchParams.has("v"));
    } catch {
      return false;
    }
  }

  /** Picks the candidate with the largest on-screen area; playing videos win ties; mostly off-screen videos are ignored. */
  function pickActiveVideo(candidates, viewport) {
    let best = null;
    let bestVisible = 0;
    for (const candidate of candidates) {
      const { left, top, right, bottom } = candidate.rect;
      const area = Math.max(0, right - left) * Math.max(0, bottom - top);
      if (!area) continue;
      const visible = Math.max(0, Math.min(right, viewport.width) - Math.max(left, 0)) *
        Math.max(0, Math.min(bottom, viewport.height) - Math.max(top, 0));
      if (visible / area < MIN_VISIBLE_RATIO) continue;
      const better = visible > bestVisible + 1 || (Math.abs(visible - bestVisible) <= 1 && candidate.playing && !best?.playing);
      if (better) {
        best = candidate;
        bestVisible = visible;
      }
    }
    return best;
  }

  /** Formats seconds as m:ss or h:mm:ss. */
  function formatTime(seconds) {
    const value = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const rest = String(value % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  }

  function nextRate(rate) {
    return RATES.find(value => value > rate + 1e-9) ?? RATES[RATES.length - 1];
  }

  function previousRate(rate) {
    return [...RATES].reverse().find(value => value < rate - 1e-9) ?? RATES[0];
  }

  function isEditable(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || "");
  }

  /** Maps a keydown event to a controller action, or null when the key belongs to the page. */
  function shortcutFor(event) {
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return null;
    if (isEditable(event.target)) return null;
    return SHORTCUTS[event.code] || null;
  }

  const STYLE = `
    :host { all: initial; }
    .bar { position: fixed; left: 0; top: 0; box-sizing: border-box; display: none; flex-direction: column; gap: 4px; padding: 6px 8px; border-radius: 10px;
      background: rgba(17, 14, 26, .78); color: #f4f1fb; font: 600 11px/1.2 system-ui, "Segoe UI", sans-serif; opacity: .45; transition: opacity .15s;
      pointer-events: auto; box-shadow: 0 6px 20px rgba(0, 0, 0, .35); }
    .bar.visible { display: flex; }
    .bar.hot, .bar:hover, .bar:focus-within { opacity: 1; }
    .row { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .time { flex: none; font-variant-numeric: tabular-nums; color: #d8d0ea; }
    .spacer { flex: 1; }
    input[type=range] { -webkit-appearance: none; appearance: none; height: 4px; border-radius: 4px; margin: 0; cursor: pointer;
      background: linear-gradient(90deg, #a48bff var(--played, 0%), rgba(255, 255, 255, .45) var(--played, 0%), rgba(255, 255, 255, .45) var(--buffered, 0%), rgba(255, 255, 255, .18) var(--buffered, 0%)); }
    input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 11px; height: 11px; border-radius: 50%; background: #fff; }
    .seek { flex: 1; min-width: 40px; }
    .volume { width: 54px; flex: none; --played: 100%; --buffered: 100%; }
    button { flex: none; min-width: 24px; height: 24px; padding: 0 6px; border: 0; border-radius: 6px; background: rgba(255, 255, 255, .1); color: inherit;
      font: inherit; cursor: pointer; }
    button:hover { background: rgba(255, 255, 255, .22); }
    button.on { background: #7858e0; }
    button.save { background: #7858e0; }
    button[hidden] { display: none; }
    .toast { position: fixed; display: none; max-width: 280px; padding: 8px 10px; border-radius: 8px; background: rgba(17, 14, 26, .92); color: #fff;
      font: 600 12px/1.4 system-ui, "Segoe UI", sans-serif; pointer-events: none; box-shadow: 0 6px 20px rgba(0, 0, 0, .4); }
    .toast.visible { display: block; }
  `;

  function element(tag, properties = {}) {
    return Object.assign(document.createElement(tag), properties);
  }

  /**
   * Builds the overlay without innerHTML so pages that enforce Trusted Types keep working. The shadow root is open for
   * testability, but every control acts only on trusted (real user) input, so page scripts cannot click it.
   */
  function buildOverlay(handlers) {
    const host = element("div");
    host.dataset.hoardiniReel = "";
    host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "open" });
    const style = element("style", { textContent: STYLE });
    const bar = element("div", { className: "bar" });
    const button = (label, title, action, className = "") => {
      const node = element("button", { type: "button", textContent: label, title, className });
      node.addEventListener("click", event => { if (event.isTrusted) handlers.action(action); });
      return node;
    };
    const play = button("▶", "재생/일시정지 (K)", "toggle");
    const time = element("span", { className: "time", textContent: "0:00 / 0:00" });
    const seek = element("input", { type: "range", min: "0", max: "1000", step: "1", value: "0", className: "seek", title: "탐색" });
    const rate = element("button", { type: "button", textContent: "1×", title: "배속 (클릭: 올리기, Shift+클릭: 내리기, [ ])" });
    rate.addEventListener("click", event => { if (event.isTrusted) handlers.action(event.shiftKey ? "slower" : "faster"); });
    const mute = button("🔊", "음소거 (M)", "mute");
    const volume = element("input", { type: "range", min: "0", max: "1", step: "0.05", value: "1", className: "volume", title: "볼륨" });
    const frameBack = button("⏮", "이전 프레임 (,)", "frameBack");
    const frameForward = button("⏭", "다음 프레임 (.)", "frameForward");
    const loop = button("🔁", "반복 (L)", "loop");
    const pip = button("⧉", "PiP (P)", "pip");
    const save = button("⬇ 저장", "Hoardini로 저장", "save", "save");
    const close = button("×", "이 페이지에서 숨기기", "dismiss");
    seek.addEventListener("input", event => { if (event.isTrusted) handlers.seek(Number(seek.value) / 1000); });
    seek.addEventListener("pointerdown", () => handlers.seeking(true));
    seek.addEventListener("pointerup", () => handlers.seeking(false));
    volume.addEventListener("input", event => { if (event.isTrusted) handlers.volume(Number(volume.value)); });
    const topRow = element("div", { className: "row" });
    topRow.append(play, seek, time);
    const bottomRow = element("div", { className: "row" });
    bottomRow.append(rate, mute, volume, frameBack, frameForward, loop, pip, element("span", { className: "spacer" }), save, close);
    bar.append(topRow, bottomRow);
    // Keep pointer, click, wheel, and key events inside the overlay so the site does not pause or skip the video.
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "touchstart", "touchend", "wheel", "keydown", "keyup"]) {
      bar.addEventListener(type, event => event.stopPropagation());
    }
    const toast = element("div", { className: "toast" });
    root.append(style, bar, toast);
    return { host, bar, toast, play, time, seek, rate, mute, volume, loop, pip, save };
  }

  /** Starts the controller on a supported page; returns quietly anywhere else. */
  function startController() {
    let site = siteOf(location.href);
    let enabled = Object.fromEntries(SITES.map(name => [name, true]));
    let playback = null;
    let dismissed = false;
    let active = null;
    let activeListeners = null;
    let guardUntil = 0;
    let applying = false;
    let seekingByUser = false;
    let frameRequested = false;
    let lastHref = location.href;
    let toastTimer = null;
    let ui = null;

    const isOn = () => Boolean(site && enabled[site] && !dismissed);

    function ensureUi() {
      if (ui) return ui;
      ui = buildOverlay({ action: runAction, seek: seekTo, seeking: value => { seekingByUser = value; }, volume: setVolume });
      document.documentElement.append(ui.host);
      return ui;
    }

    function showToast(message, duration = 4000) {
      const { toast, bar } = ensureUi();
      toast.textContent = message;
      const rect = bar.getBoundingClientRect();
      toast.style.left = `${Math.max(8, rect.left)}px`;
      toast.style.top = `${Math.max(8, rect.top - 52)}px`;
      toast.classList.add("visible");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove("visible"), duration);
    }

    function savePlayback() {
      if (!active) return;
      playback = { volume: active.volume, muted: active.muted, rate: active.playbackRate };
      chrome.storage.local.set({ [PLAYBACK_KEY]: playback }).catch(() => {});
    }

    function applyPlayback(video) {
      if (!playback || !video) return;
      applying = true;
      try {
        const wasPlaying = !video.paused;
        video.volume = Math.min(1, Math.max(0, Number(playback.volume) || 0));
        video.playbackRate = RATES.includes(playback.rate) ? playback.rate : 1;
        video.muted = Boolean(playback.muted);
        if (wasPlaying && !playback.muted) {
          // Unmuting without user activation makes Chrome pause the video; keep it playing muted in that case.
          setTimeout(() => {
            if (video === active && video.paused) {
              video.muted = true;
              video.play().catch(() => {});
            }
          }, AUTOPLAY_GUARD_MS);
        }
      } finally {
        setTimeout(() => { applying = false; }, 0);
      }
    }

    function onMediaChange() {
      if (applying || !active) return;
      if (Date.now() < guardUntil) {
        // The site forced a value right after switching videos (e.g. auto-mute); restore the user's choice.
        applyPlayback(active);
        return;
      }
      savePlayback();
    }

    function attach(video) {
      activeListeners?.abort();
      active = video;
      if (!video) return;
      activeListeners = new AbortController();
      const options = { signal: activeListeners.signal };
      guardUntil = Date.now() + SITE_GUARD_MS;
      applyPlayback(video);
      let firstPlay = true;
      const reapply = () => {
        if (!firstPlay) return;
        firstPlay = false;
        guardUntil = Date.now() + SITE_GUARD_MS;
        applyPlayback(video);
      };
      video.addEventListener("loadedmetadata", reapply, options);
      video.addEventListener("play", reapply, options);
      video.addEventListener("volumechange", onMediaChange, options);
      video.addEventListener("ratechange", onMediaChange, options);
    }

    function candidates() {
      return [...document.querySelectorAll("video")].map(video => ({
        video,
        rect: video.getBoundingClientRect(),
        playing: !video.paused && !video.ended
      }));
    }

    function refresh() {
      frameRequested = false;
      if (location.href !== lastHref) {
        lastHref = location.href;
        site = siteOf(location.href);
      }
      if (!isOn()) {
        if (ui) ui.bar.classList.remove("visible");
        attach(null);
        return;
      }
      const chosen = pickActiveVideo(candidates(), { width: innerWidth, height: innerHeight })?.video || null;
      if (chosen !== active) attach(chosen);
      render();
    }

    function scheduleRefresh() {
      if (frameRequested) return;
      frameRequested = true;
      requestAnimationFrame(refresh);
    }

    function render() {
      if (!active || !isOn()) return;
      const view = ensureUi();
      const rect = active.getBoundingClientRect();
      const width = Math.max(220, Math.min(rect.width - 16, 560));
      const bottom = Math.min(rect.bottom, innerHeight) - 8;
      view.bar.style.width = `${width}px`;
      view.bar.style.transform = `translate(${Math.round(rect.left + (rect.width - width) / 2)}px, ${Math.round(bottom - 62)}px)`;
      view.bar.classList.add("visible");
      const duration = Number.isFinite(active.duration) ? active.duration : 0;
      view.play.textContent = active.paused ? "▶" : "❚❚";
      view.time.textContent = `${formatTime(active.currentTime)} / ${formatTime(duration)}`;
      const played = duration ? active.currentTime / duration : 0;
      let buffered = 0;
      for (let index = 0; index < active.buffered.length; index++) {
        if (active.buffered.start(index) <= active.currentTime + 0.1) buffered = Math.max(buffered, active.buffered.end(index));
      }
      if (!seekingByUser) view.seek.value = String(Math.round(played * 1000));
      view.seek.style.setProperty("--played", `${(played * 100).toFixed(2)}%`);
      view.seek.style.setProperty("--buffered", `${duration ? ((buffered / duration) * 100).toFixed(2) : 0}%`);
      view.rate.textContent = `${active.playbackRate}×`;
      view.mute.textContent = active.muted || active.volume === 0 ? "🔇" : "🔊";
      view.volume.value = String(active.muted ? 0 : active.volume);
      view.loop.classList.toggle("on", active.loop);
      view.pip.hidden = !document.pictureInPictureEnabled || active.disablePictureInPicture;
      view.save.title = /^blob:/.test(active.currentSrc || active.src || "") ? "Hoardini 재생 녹화로 저장 (페이지 새로고침)" : "Hoardini로 저장";
    }

    function tick() {
      if (active && isOn()) render();
      requestAnimationFrame(tick);
    }

    function seekTo(ratio) {
      if (!active || !Number.isFinite(active.duration)) return;
      active.currentTime = Math.max(0, Math.min(active.duration, ratio * active.duration));
    }

    function setVolume(value) {
      if (!active) return;
      active.volume = value;
      active.muted = value === 0;
      savePlayback();
    }

    async function save() {
      const video = active;
      if (!video) return;
      const src = video.currentSrc || video.src || "";
      const blob = src.startsWith("blob:");
      if (blob && !hasStableVideoUrl(location.href)) {
        showToast("이 페이지는 새로고침하면 다른 영상이 나올 수 있습니다. 영상을 열어 고유 주소(/reel/…, /shorts/…)에서 저장하세요.", 6000);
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

    function runAction(action) {
      const video = active;
      if (!video) return;
      if (action === "toggle") video.paused ? video.play().catch(() => {}) : video.pause();
      else if (action === "back" || action === "forward") {
        const delta = action === "back" ? -SEEK_SECONDS : SEEK_SECONDS;
        video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta));
      } else if (action === "frameBack" || action === "frameForward") {
        video.pause();
        video.currentTime = Math.max(0, video.currentTime + (action === "frameBack" ? -FRAME_SECONDS : FRAME_SECONDS));
      } else if (action === "faster" || action === "slower") {
        video.playbackRate = action === "faster" ? nextRate(video.playbackRate) : previousRate(video.playbackRate);
        savePlayback();
      } else if (action === "mute") {
        video.muted = !video.muted;
        if (!video.muted && video.volume === 0) video.volume = 0.5;
        savePlayback();
      } else if (action === "loop") video.loop = !video.loop;
      else if (action === "pip") {
        if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
        else video.requestPictureInPicture?.().catch(() => {});
      } else if (action === "save") save();
      else if (action === "dismiss") {
        dismissed = true;
        refresh();
      }
      render();
    }

    window.addEventListener("keydown", event => {
      if (!event.isTrusted || !isOn() || !active) return;
      const action = shortcutFor(event);
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      runAction(action);
    }, true);
    document.addEventListener("pointermove", event => {
      if (!ui || !active) return;
      const rect = active.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      ui.bar.classList.toggle("hot", inside);
    }, { passive: true });
    window.addEventListener("scroll", scheduleRefresh, { passive: true, capture: true });
    window.addEventListener("resize", scheduleRefresh, { passive: true });
    new MutationObserver(scheduleRefresh).observe(document.documentElement, { childList: true, subtree: true });
    globalThis.navigation?.addEventListener?.("navigatesuccess", scheduleRefresh);
    setInterval(scheduleRefresh, 1000);

    chrome.storage.local.get([SETTINGS_KEY, PLAYBACK_KEY]).then(saved => {
      enabled = { ...enabled, ...(saved[SETTINGS_KEY] || {}) };
      playback = saved[PLAYBACK_KEY] || null;
      scheduleRefresh();
    }).catch(() => scheduleRefresh());
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (changes[SETTINGS_KEY]) enabled = { ...enabled, ...(changes[SETTINGS_KEY].newValue || {}) };
      if (changes[PLAYBACK_KEY]?.newValue) playback = changes[PLAYBACK_KEY].newValue;
      scheduleRefresh();
    });
    requestAnimationFrame(tick);
    return { refresh, runAction };
  }

  return { siteOf, hasStableVideoUrl, pickActiveVideo, formatTime, nextRate, previousRate, shortcutFor, startController, SETTINGS_KEY, PLAYBACK_KEY, SITES, RATES };
})();
globalThis.HoardiniReel = HoardiniReel;

if (typeof module !== "undefined") module.exports = HoardiniReel;
else if (typeof chrome !== "undefined" && chrome.runtime?.id && /^https?:$/.test(location.protocol) && !globalThis.__hoardiniReelStarted) {
  globalThis.__hoardiniReelStarted = true;
  HoardiniReel.startController();
}
