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
