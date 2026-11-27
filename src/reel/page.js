/* DOM queries for the reel controller: on-screen video geometry and feed permalinks. */
import { MAX_PERMALINK_DEPTH, permalinkFrom } from "./model.js";

/** Visible part of a video after CSS hiding, ancestor overflow clipping, and the viewport; null when hidden. */
function clippedRect(video) {
  // Opacity is not checked: TikTok plays its visible video through an element styled with opacity 0.
  if (video.checkVisibility && !video.checkVisibility({ checkVisibilityCSS: true })) return null;
  let { left, top, right, bottom } = video.getBoundingClientRect();
  // <body>/<html> overflow applies to the viewport (clipped below), not their own boxes: YouTube's body is 0 px tall.
  for (let node = video.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = node.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
    if (right <= left || bottom <= top) return null;
  }
  left = Math.max(left, 0);
  top = Math.max(top, 0);
  right = Math.min(right, innerWidth);
  bottom = Math.min(bottom, innerHeight);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function candidates() {
  return [...document.querySelectorAll("video")].map(video => ({
    video,
    rect: video.getBoundingClientRect(),
    clip: clippedRect(video),
    playing: !video.paused && !video.ended
  }));
}

/** Finds the closest same-site permalink around a feed video by searching outward through its ancestors. */
function findPermalink(video) {
  let node = video.parentElement;
  for (let depth = 0; node && node !== document.body && depth < MAX_PERMALINK_DEPTH; depth++) {
    const hrefs = [...node.querySelectorAll("a[href]")].slice(0, 200).map(anchor => anchor.getAttribute("href"));
    const link = permalinkFrom(hrefs, location.href);
    if (link) return link;
    // A post container is the boundary; going higher would reach other posts' links.
    if (node.tagName === "ARTICLE") return null;
    node = node.parentElement;
  }
  return null;
}

export { clippedRect, candidates, findPermalink };
