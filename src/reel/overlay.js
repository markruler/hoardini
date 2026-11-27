/* Shadow-DOM overlay for the reel controller: the control bar, the toast, and the photo save button. */
import { t } from "../shared/i18n/index.js";

const STYLE = `
  :host { all: initial; }
  .bar { position: fixed; left: 0; top: 0; box-sizing: border-box; display: none; flex-direction: column; gap: 4px; padding: 6px 8px; border-radius: 10px;
    background: rgba(17, 14, 26, .78); color: #f4f1fb; font: 600 11px/1.2 system-ui, "Segoe UI", sans-serif; opacity: 0; transition: opacity .15s;
    pointer-events: none; box-shadow: 0 6px 20px rgba(0, 0, 0, .35); }
  .bar.visible { display: flex; }
  .bar.hot, .bar.flash { opacity: 1; pointer-events: auto; }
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
  .toast { position: fixed; display: none; max-width: 300px; padding: 8px 10px; border-radius: 8px; background: rgba(17, 14, 26, .92); color: #fff;
    font: 600 12px/1.4 system-ui, "Segoe UI", sans-serif; pointer-events: none; box-shadow: 0 6px 20px rgba(0, 0, 0, .4); }
  .toast.visible { display: block; }
  .toast.interactive { pointer-events: auto; }
  .toast button { display: block; height: 26px; margin-top: 8px; background: #7858e0; }
  .photo-save { position: fixed; left: 0; top: 0; display: none; height: 28px; padding: 0 10px; background: rgba(120, 88, 224, .95); color: #fff;
    font: 700 12px/1 system-ui, "Segoe UI", sans-serif; pointer-events: auto; box-shadow: 0 4px 14px rgba(0, 0, 0, .35); }
  .photo-save.visible { display: block; }
  .photo-save:hover { background: #8f72f0; }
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
  const play = button("▶", "", "toggle");
  const time = element("span", { className: "time", textContent: "0:00 / 0:00" });
  const seek = element("input", { type: "range", min: "0", max: "1000", step: "1", value: "0", className: "seek" });
  const rate = element("button", { type: "button", textContent: "1×" });
  rate.addEventListener("click", event => { if (event.isTrusted) handlers.action(event.shiftKey ? "slower" : "faster"); });
  const mute = button("🔊", "", "mute");
  const volume = element("input", { type: "range", min: "0", max: "1", step: "0.05", value: "1", className: "volume" });
  const frameBack = button("⏮", "", "frameBack");
  const frameForward = button("⏭", "", "frameForward");
  const loop = button("🔁", "", "loop");
  const pip = button("⧉", "", "pip");
  const save = button("", "", "save", "save");
  const close = button("×", "", "dismiss");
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
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "touchstart", "touchend", "wheel"]) {
    toast.addEventListener(type, event => event.stopPropagation());
  }
  const photoSave = element("button", { type: "button", className: "photo-save" });
  photoSave.addEventListener("click", event => { if (event.isTrusted) handlers.photo(); });
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "touchstart", "touchend", "wheel"]) {
    photoSave.addEventListener(type, event => event.stopPropagation());
  }
  root.append(style, bar, toast, photoSave);
  const ui = { host, bar, toast, photoSave, play, time, seek, rate, mute, volume, frameBack, frameForward, loop, pip, save, close };
  applyOverlayLanguage(ui);
  return ui;
}

// Tooltip message key for each overlay control; the save button title also changes per video in render().
const TITLE_KEYS = {
  play: "reel.control.play",
  seek: "reel.control.seek",
  rate: "reel.control.rate",
  mute: "reel.control.mute",
  volume: "reel.control.volume",
  frameBack: "reel.control.frameBack",
  frameForward: "reel.control.frameForward",
  loop: "reel.control.loop",
  pip: "reel.control.pip",
  save: "reel.control.saveTitle",
  close: "reel.control.dismiss",
  photoSave: "reel.photo.saveTitle",
};

/** Applies the current language to the overlay's button labels and tooltips. */
function applyOverlayLanguage(ui) {
  for (const [name, key] of Object.entries(TITLE_KEYS)) ui[name].title = t(key);
  ui.save.textContent = t("reel.control.save");
  ui.photoSave.textContent = t("reel.photo.save");
}

export { element, buildOverlay, applyOverlayLanguage };
