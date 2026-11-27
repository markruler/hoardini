import test from "node:test";
import assert from "node:assert/strict";
import * as Scan from "../src/shared/image-scan.js";

const BASE = "https://example.com/gallery/page.html";

test("parseSrcset keeps commas inside data URLs and resolves relative candidates", () => {
  const candidates = Scan.parseSrcset("small.jpg 320w, data:image/png;base64,AAA,BBB 640w, /big.jpg 1280w", BASE);
  assert.deepEqual(candidates.map(candidate => [candidate.url, candidate.width]), [
    ["https://example.com/gallery/small.jpg", 320],
    ["data:image/png;base64,AAA,BBB", 640],
    ["https://example.com/big.jpg", 1280]
  ]);
});

test("bestSrcsetCandidate prefers the widest or densest candidate", () => {
  assert.equal(Scan.bestSrcsetCandidate("a.jpg 300w, b.jpg 1200w, c.jpg 800w", BASE).url, "https://example.com/gallery/b.jpg");
  assert.equal(Scan.bestSrcsetCandidate("a.jpg, b.jpg 2x, c.jpg 1.5x", BASE).url, "https://example.com/gallery/b.jpg");
  assert.equal(Scan.bestSrcsetCandidate("", BASE), null);
});

test("cssUrls extracts quoted, unquoted, escaped, and multiple url() values", () => {
  const value = 'url("a.png"), url(\'b c.webp\'), url(/d.gif), image-set(url("e@2x.png") 2x), url("f\\"g.jpg")';
  assert.deepEqual(Scan.cssUrls(value, BASE), [
    "https://example.com/gallery/a.png",
    "https://example.com/gallery/b%20c.webp",
    "https://example.com/d.gif",
    "https://example.com/gallery/e@2x.png",
    "https://example.com/gallery/f%22g.jpg"
  ]);
  assert.deepEqual(Scan.cssUrls("none", BASE), []);
});

test("normalizeUrl accepts http(s) and data:image only", () => {
  assert.equal(Scan.normalizeUrl("photo.jpg#zoom", BASE), "https://example.com/gallery/photo.jpg");
  assert.equal(Scan.normalizeUrl("data:image/gif;base64,R0lG", BASE), "data:image/gif;base64,R0lG");
  assert.equal(Scan.normalizeUrl("data:text/html,<b>x</b>", BASE), "");
  assert.equal(Scan.normalizeUrl("blob:https://example.com/1", BASE), "");
  assert.equal(Scan.normalizeUrl("javascript:alert(1)", BASE), "");
});

test("imageType reads MIME types, extensions, data URLs, and CDN format parameters", () => {
  assert.equal(Scan.imageType("https://cdn.example/a.JPEG"), "jpg");
  assert.equal(Scan.imageType("https://cdn.example/a", "image/webp; charset=binary"), "webp");
  assert.equal(Scan.imageType("data:image/svg+xml;charset=utf-8,%3Csvg"), "svg");
  assert.equal(Scan.imageType("https://cdn.example/render?fm=avif&w=400"), "avif");
  assert.equal(Scan.imageType("https://cdn.example/page.html"), "other");
});

test("dedupe merges duplicate URLs and keeps the largest dimensions and all sources", () => {
  const merged = Scan.dedupe([
    { url: "https://example.com/a.jpg", source: "img", width: 100, height: 50 },
    { url: "https://example.com/a.jpg", source: "srcset", width: 800, height: 0, alt: "cat" },
    { url: "https://example.com/b.jpg", source: "css", width: 0, height: 0 }
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual([merged[0].width, merged[0].height, merged[0].alt], [800, 50, "cat"]);
  assert.deepEqual(merged[0].sources, ["img", "srcset"]);
});

test("suggestName creates safe names with an extension", () => {
  assert.equal(Scan.suggestName({ url: "https://example.com/photos/Sunset%20Beach.jpeg?w=1" }, 0), "Sunset Beach.jpg");
  assert.equal(Scan.suggestName({ url: "https://example.com/i/0123456789abcdef0123456789abcdef" }, 4, "image/png"), "image-005.png");
  assert.equal(Scan.suggestName({ url: "data:image/svg+xml,%3Csvg%3E", source: "svg" }, 1), "inline-svg-002.svg");
  assert.equal(Scan.suggestName({ url: "https://example.com/a:b*c%3F.gif" }, 0), "a b c.gif");
});
