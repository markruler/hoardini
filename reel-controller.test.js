const test = require("node:test");
const assert = require("node:assert/strict");
const Reel = require("./reel-controller.js");

test("siteOf enables only short-form pages on supported sites", () => {
  assert.equal(Reel.siteOf("https://www.youtube.com/shorts/abc123"), "youtube");
  assert.equal(Reel.siteOf("https://www.youtube.com/watch?v=abc123"), null);
  assert.equal(Reel.siteOf("https://m.youtube.com/"), null);
  assert.equal(Reel.siteOf("https://www.instagram.com/reels/xyz/"), "instagram");
  assert.equal(Reel.siteOf("https://www.instagram.com/"), "instagram");
  assert.equal(Reel.siteOf("https://www.tiktok.com/@user/video/123"), "tiktok");
  assert.equal(Reel.siteOf("https://www.facebook.com/reel/987"), "facebook");
  assert.equal(Reel.siteOf("https://www.facebook.com/watch/?v=987"), "facebook");
  assert.equal(Reel.siteOf("https://www.facebook.com/groups/1"), null);
  assert.equal(Reel.siteOf("https://evil-youtube.com/shorts/x"), null);
  assert.equal(Reel.siteOf("not a url"), null);
});

test("hasStableVideoUrl distinguishes single-video pages from feeds", () => {
  assert.equal(Reel.hasStableVideoUrl("https://www.youtube.com/shorts/abc"), true);
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/reel/abc/"), true);
  assert.equal(Reel.hasStableVideoUrl("https://www.tiktok.com/@user/video/123"), true);
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/"), false);
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/stories/someone/3512345678901234567/"), true, "a story item URL is stable");
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/stories/highlights/17900000000000000/"), false, "highlights do not name the item");
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/stories/someone/"), false);
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/ee1518569/reel/DMabc123xyz/"), true, "author-prefixed reel link");
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/ee1518569/p/DMabc123xyz/"), true, "author-prefixed post link");
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/reels/audio/1234567890/"), false, "audio pages are not videos");
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/ee1518569/reels/"), false, "a profile's reels tab is a feed");
  assert.equal(Reel.hasStableVideoUrl("https://www.instagram.com/explore/reels/"), false);
  assert.equal(Reel.hasStableVideoUrl("https://www.tiktok.com/foryou"), false);
});

test("pickActiveVideo prefers the largest visible video and ignores mostly hidden ones", () => {
  const viewport = { width: 400, height: 800 };
  const top = { id: "top", playing: false, rect: { left: 0, top: -500, right: 400, bottom: 200 } };
  const main = { id: "main", playing: false, rect: { left: 0, top: 200, right: 400, bottom: 800 } };
  const offscreen = { id: "off", playing: true, rect: { left: 0, top: 800, right: 400, bottom: 1500 } };
  assert.equal(Reel.pickActiveVideo([top, main, offscreen], viewport).id, "main");
  const twinA = { id: "a", playing: false, rect: { left: 0, top: 0, right: 200, bottom: 400 } };
  const twinB = { id: "b", playing: true, rect: { left: 200, top: 0, right: 400, bottom: 400 } };
  assert.equal(Reel.pickActiveVideo([twinA, twinB], viewport).id, "b", "playing wins a tie");
  assert.equal(Reel.pickActiveVideo([top, offscreen], viewport), null);
  assert.equal(Reel.pickActiveVideo([{ id: "zero", playing: true, rect: { left: 0, top: 0, right: 0, bottom: 0 } }], viewport), null);
});

test("shortcutFor maps physical keys and ignores editable targets and modifiers", () => {
  const key = (code, extra = {}) => Reel.shortcutFor({ code, target: { tagName: "DIV" }, ...extra });
  assert.equal(key("KeyK"), "toggle");
  assert.equal(key("ArrowRight"), "forward");
  assert.equal(key("BracketRight"), "faster");
  assert.equal(key("KeyM"), "mute");
  assert.equal(key("ArrowUp"), null, "arrow up stays with the site");
  assert.equal(key("Space"), null, "space stays with the site");
  assert.equal(key("KeyK", { ctrlKey: true }), null);
  assert.equal(key("KeyK", { isComposing: true }), null);
  assert.equal(key("KeyK", { target: { tagName: "INPUT" } }), null);
  assert.equal(key("KeyK", { target: { tagName: "DIV", isContentEditable: true } }), null);
});

test("formatTime and rate steps", () => {
  assert.equal(Reel.formatTime(0), "0:00");
  assert.equal(Reel.formatTime(65.9), "1:05");
  assert.equal(Reel.formatTime(3725), "1:02:05");
  assert.equal(Reel.formatTime(Number.NaN), "0:00");
  assert.equal(Reel.nextRate(1), 1.25);
  assert.equal(Reel.nextRate(3), 3);
  assert.equal(Reel.previousRate(1), 0.75);
  assert.equal(Reel.previousRate(0.25), 0.25);
  assert.equal(Reel.nextRate(1.1), 1.25);
});

test("pickActiveVideo ignores a video clipped away by a carousel", () => {
  const viewport = { width: 900, height: 800 };
  // Slid out of an overflow:hidden carousel: still inside the viewport, but its clipped rectangle is empty.
  const slidOut = { id: "slid", playing: true, rect: { left: 450, top: 0, right: 850, bottom: 700 }, clip: null };
  assert.equal(Reel.pickActiveVideo([slidOut], viewport), null);
  const partlyClipped = { id: "part", playing: false, rect: { left: 0, top: 0, right: 400, bottom: 700 }, clip: { left: 0, top: 0, right: 100, bottom: 700 } };
  assert.equal(Reel.pickActiveVideo([partlyClipped], viewport), null, "only 25% visible after clipping");
  const shown = { id: "shown", playing: false, rect: { left: 0, top: 0, right: 400, bottom: 700 }, clip: { left: 0, top: 0, right: 400, bottom: 700 } };
  assert.equal(Reel.pickActiveVideo([slidOut, shown], viewport).id, "shown");
});

test("permalinkFrom picks the first same-site single-video link", () => {
  const feed = "https://www.instagram.com/";
  assert.equal(Reel.permalinkFrom(["/explore/", "/p/ABC123/", "/reel/XYZ/"], feed), "https://www.instagram.com/p/ABC123/");
  assert.equal(Reel.permalinkFrom(["/ee1518569/", "/reels/audio/998877/", "/ee1518569/reel/DMcode1/"], feed), "https://www.instagram.com/ee1518569/reel/DMcode1/",
    "profile and audio links are skipped before the author-prefixed reel link");
  assert.equal(Reel.permalinkFrom(["https://other.example/reel/1/", "/accounts/"], feed), null, "other sites and non-video links are skipped");
  assert.equal(Reel.permalinkFrom(["/reel/SAME/#comments"], "https://www.instagram.com/reel/SAME/"), null, "the current page is skipped");
  assert.equal(Reel.permalinkFrom(["/@user/video/7300000000000000000"], "https://www.tiktok.com/foryou"), "https://www.tiktok.com/@user/video/7300000000000000000");
  assert.equal(Reel.permalinkFrom(["javascript:void(0)", "/reels/42/"], "https://www.facebook.com/"), "https://www.facebook.com/reels/42/");
});

test("pickPhoto looks through overlays but yields to videos and skips small images", () => {
  const overlay = { tagName: "DIV", rect: { width: 600, height: 600 } };
  const photo = { tagName: "IMG", naturalWidth: 1080, rect: { width: 600, height: 600 } };
  assert.equal(Reel.pickPhoto([overlay, photo]), photo, "a transparent site overlay above the photo is skipped");
  const avatar = { tagName: "IMG", naturalWidth: 150, rect: { width: 32, height: 32 } };
  assert.equal(Reel.pickPhoto([avatar, photo]), null, "the topmost image decides; a tiny avatar does not count");
  const video = { tagName: "VIDEO", rect: { width: 600, height: 600 } };
  assert.equal(Reel.pickPhoto([overlay, video, photo]), null, "videos use the control bar instead");
  assert.equal(Reel.pickPhoto([{ tagName: "IMG", naturalWidth: 120, rect: { width: 300, height: 300 } }]), null, "upscaled thumbnails are skipped");
  assert.equal(Reel.pickPhoto([overlay]), null);
});
