/* Pure rules for the short-form video controller: site detection, video choice, permalinks, and shortcuts. */
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];
const FRAME_SECONDS = 1 / 30;
const SEEK_SECONDS = 5;
const MIN_VISIBLE_RATIO = 0.5;
const SITE_GUARD_MS = 800;
const MAX_PERMALINK_DEPTH = 40;
const FLASH_MS = 1500;
const MIN_PHOTO_EDGE = 150;
const MIN_PHOTO_NATURAL = 200;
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
    // Instagram story items (/stories/<user>/<id>/) reload to the same item; highlights (/stories/highlights/<id>/) do not.
    if (/^\/stories\/(?!highlights\/)[^/]+\/\d+/.test(url.pathname)) return true;
    // Audio pages (/reels/audio/<id>/) are not single videos.
    if (/^\/reels\/audio\//.test(url.pathname)) return false;
    // Instagram links may carry the author first: /<user>/reel/<code>/ and /<user>/p/<code>/.
    return /^\/(?:[^/]+\/)?(shorts|reel|reels|p|tv)\/[^/]+/.test(url.pathname) ||
      /\/video\/\d+/.test(url.pathname) ||
      (url.pathname.startsWith("/watch") && url.searchParams.has("v"));
  } catch {
    return false;
  }
}

/**
 * Returns the first same-site link that identifies a single video (e.g. /reel/…, /p/…, /video/123), skipping the
 * current page; used to send feed viewers to a URL where playback capture reloads the same video.
 */
function permalinkFrom(hrefs, currentHref) {
  let current;
  try { current = new URL(currentHref); } catch { return null; }
  for (const href of hrefs) {
    let url;
    try { url = new URL(href, current); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (url.hostname !== current.hostname) continue;
    url.hash = "";
    if (url.href === current.href || !hasStableVideoUrl(url.href)) continue;
    return url.href;
  }
  return null;
}

/** Picks the candidate with the largest on-screen area; playing videos win ties; mostly off-screen videos are ignored. */
function pickActiveVideo(candidates, viewport) {
  let best = null;
  let bestVisible = 0;
  for (const candidate of candidates) {
    const { left, top, right, bottom } = candidate.rect;
    const area = Math.max(0, right - left) * Math.max(0, bottom - top);
    if (!area) continue;
    // `clip` is the part left after ancestors with overflow clipping (carousels) and the viewport; null means hidden.
    const box = candidate.clip === undefined ? { left, top, right, bottom } : candidate.clip;
    if (!box) continue;
    const visible = Math.max(0, Math.min(box.right, viewport.width) - Math.max(box.left, 0)) *
      Math.max(0, Math.min(box.bottom, viewport.height) - Math.max(box.top, 0));
    if (visible / area < MIN_VISIBLE_RATIO) continue;
    const better = visible > bestVisible + 1 || (Math.abs(visible - bestVisible) <= 1 && candidate.playing && !best?.playing);
    if (better) {
      best = candidate;
      bestVisible = visible;
    }
  }
  return best;
}

/**
 * Picks the photo under the pointer from a top-to-bottom element stack (document.elementsFromPoint), looking through
 * transparent overlays. Returns null when a video sits above it or the image is too small to be content.
 */
function pickPhoto(stack) {
  for (const entry of stack) {
    if (entry.tagName === "VIDEO") return null;
    if (entry.tagName !== "IMG") continue;
    const { width, height } = entry.rect;
    if (width < MIN_PHOTO_EDGE || height < MIN_PHOTO_EDGE || (entry.naturalWidth || 0) < MIN_PHOTO_NATURAL) return null;
    return entry;
  }
  return null;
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

export {
  RATES, FRAME_SECONDS, SEEK_SECONDS, MIN_VISIBLE_RATIO, SITE_GUARD_MS, MAX_PERMALINK_DEPTH, FLASH_MS, AUTOPLAY_GUARD_MS,
  SETTINGS_KEY, PLAYBACK_KEY, SITES,
  siteOf, hasStableVideoUrl, permalinkFrom, pickActiveVideo, pickPhoto, formatTime, nextRate, previousRate, shortcutFor,
};
