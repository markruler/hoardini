/* Reel controller runtime: picks the active video, renders the overlay, and handles shortcuts and saves. */
import {
  RATES, FRAME_SECONDS, SEEK_SECONDS, MIN_VISIBLE_RATIO, SITE_GUARD_MS, FLASH_MS, AUTOPLAY_GUARD_MS,
  SETTINGS_KEY, PLAYBACK_KEY, SITES,
  siteOf, pickActiveVideo, pickPhoto, formatTime, nextRate, previousRate, shortcutFor,
} from "./model.js";
import { t } from "../shared/i18n/index.js";
import { element, buildOverlay, applyOverlayLanguage } from "./overlay.js";
import { clippedRect, candidates } from "./page.js";
import { savePhotoImage, saveVideo } from "./save.js";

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
  let flashTimer = null;
  let photo = null;
  let photoPointer = null;
  let photoFrameRequested = false;
  let ui = null;

  const isOn = () => Boolean(site && enabled[site] && !dismissed);

  function ensureUi() {
    if (ui) return ui;
    ui = buildOverlay({ action: runAction, seek: seekTo, seeking: value => { seekingByUser = value; }, volume: setVolume, photo: savePhoto });
    document.documentElement.append(ui.host);
    return ui;
  }

  /** Shows a message above the bar; `action` adds one button that runs only on a real user click. */
  function showToast(message, duration = 4000, action = null, anchor = null) {
    const { toast, bar } = ensureUi();
    const text = element("div", { textContent: message });
    toast.replaceChildren(text);
    toast.classList.toggle("interactive", Boolean(action));
    if (action) {
      const button = element("button", { type: "button", textContent: action.label });
      button.addEventListener("click", event => { if (event.isTrusted) action.run(); });
      toast.append(button);
    }
    toast.classList.add("visible");
    // Measure after rendering so multi-line messages sit above the bar instead of covering it.
    const rect = anchor || bar.getBoundingClientRect();
    toast.style.left = `${Math.max(8, rect.left)}px`;
    toast.style.top = `${Math.max(8, rect.top - toast.offsetHeight - 8)}px`;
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

  /** Briefly reveals the bar after a keyboard shortcut so the change is visible without hovering. */
  function flashBar() {
    if (!ui) return;
    ui.bar.classList.add("flash");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => ui?.bar.classList.remove("flash"), FLASH_MS);
  }

  function hideBar() {
    ui?.bar.classList.remove("visible", "hot", "flash");
  }

  function refresh() {
    frameRequested = false;
    if (location.href !== lastHref) {
      lastHref = location.href;
      site = siteOf(location.href);
    }
    if (!isOn()) {
      hideBar();
      attach(null);
      return;
    }
    const chosen = pickActiveVideo(candidates(), { width: innerWidth, height: innerHeight })?.video || null;
    if (chosen !== active) attach(chosen);
    if (!active) hideBar();
    else render();
  }

  function scheduleRefresh() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(refresh);
  }

  function render() {
    if (!active || !isOn()) return;
    const view = ensureUi();
    const full = active.getBoundingClientRect();
    const rect = clippedRect(active);
    // Slid out of a carousel or scrolled mostly away: hide now and let the next refresh pick another video.
    if (!rect || ((rect.right - rect.left) * (rect.bottom - rect.top)) / Math.max(1, full.width * full.height) < MIN_VISIBLE_RATIO) {
      hideBar();
      scheduleRefresh();
      return;
    }
    const visibleWidth = rect.right - rect.left;
    const width = Math.max(220, visibleWidth - 16);
    view.bar.style.width = `${width}px`;
    view.bar.style.transform = `translate(${Math.round(rect.left + (visibleWidth - width) / 2)}px, ${Math.round(rect.bottom - 8 - 62)}px)`;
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
    view.save.title = t(/^blob:/.test(active.currentSrc || active.src || "") ? "reel.control.saveCaptureTitle" : "reel.control.saveTitle");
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

  /** Shows the photo save button over the content image under the pointer (looking through site overlays). */
  function updatePhotoButton() {
    photoFrameRequested = false;
    if (!isOn() || !photoPointer) {
      hidePhotoButton();
      return;
    }
    const stack = document.elementsFromPoint(photoPointer.x, photoPointer.y);
    // While the pointer is on our own button, keep the current photo.
    if (ui && stack[0] === ui.host && photo) return;
    const found = pickPhoto(stack.map(node => ({
      node,
      tagName: node.tagName,
      naturalWidth: node.naturalWidth,
      rect: node.getBoundingClientRect()
    })));
    photo = found?.node || null;
    if (!photo) {
      hidePhotoButton();
      return;
    }
    const view = ensureUi();
    const rect = photo.getBoundingClientRect();
    view.photoSave.classList.add("visible");
    const left = Math.min(rect.right, innerWidth) - view.photoSave.offsetWidth - 10;
    view.photoSave.style.transform = `translate(${Math.round(Math.max(rect.left + 10, left))}px, ${Math.round(Math.max(rect.top, 0) + 10)}px)`;
  }

  function hidePhotoButton() {
    photo = null;
    ui?.photoSave.classList.remove("visible");
  }

  function savePhoto() {
    return savePhotoImage(photo, showToast);
  }

  function save() {
    return saveVideo(active, showToast);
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
    flashBar();
  }, true);
  document.addEventListener("pointermove", event => {
    photoPointer = { x: event.clientX, y: event.clientY };
    if (!photoFrameRequested) {
      photoFrameRequested = true;
      requestAnimationFrame(updatePhotoButton);
    }
    if (!ui || !active) return;
    const rect = clippedRect(active);
    const inside = Boolean(rect) && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    ui.bar.classList.toggle("hot", inside);
  }, { passive: true });
  window.addEventListener("scroll", scheduleRefresh, { passive: true, capture: true });
  window.addEventListener("scroll", () => {
    if (!photoPointer || photoFrameRequested) return;
    photoFrameRequested = true;
    requestAnimationFrame(updatePhotoButton);
  }, { passive: true, capture: true });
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
  /** Re-applies the current language to the overlay after the language setting changes. */
  function refreshLanguage() {
    if (!ui) return;
    applyOverlayLanguage(ui);
    if (active && isOn()) render();
  }

  return { refresh, runAction, refreshLanguage };
}

export { startController };
