import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const hookScript = readFileSync(new URL("../generated/mse-hook.js", import.meta.url), "utf8");
const ORIGIN = "https://video.example";
const BLOB = `blob:${ORIGIN}/main`;

function createVideo({ duration = 100, bufferedEnd = 0 } = {}) {
  const video = {
    tagName: "VIDEO",
    src: BLOB,
    duration,
    currentTime: 0,
    paused: false,
    ended: false,
    muted: false,
    videoWidth: 640,
    videoHeight: 360,
    bufferedEnd,
    pause() { this.paused = true; },
    play() { this.paused = false; return Promise.resolve(); }
  };
  video.buffered = {
    get length() { return 1; },
    start: () => 0,
    end: () => video.bufferedEnd
  };
  return video;
}

function loadHook({ arm = null, video = createVideo() } = {}) {
  const clock = { now: 1_000_000 };
  const intervals = [];
  const storage = new Map();
  if (arm) storage.set("media-catcher:capture-arm", JSON.stringify({ token: "t", createdAt: clock.now, ...arm }));
  const windowListeners = {};
  const win = { addEventListener: (type, listener) => { windowListeners[type] = listener; }, location: { origin: ORIGIN } };
  class FakeSourceBuffer {
    constructor() { this.timestampOffset = 0; this.appends = 0; }
    appendBuffer() { this.appends++; }
    abort() { this.aborts = (this.aborts || 0) + 1; }
    changeType() {}
  }
  class FakeMediaSource {
    constructor() { this.duration = 100; }
    addSourceBuffer() { return new FakeSourceBuffer(); }
    endOfStream() {}
  }
  const context = {
    window: win,
    document: { querySelectorAll: selector => selector.split(",").map(part => part.trim()).includes(video.tagName.toLowerCase()) ? [video] : [], getElementById: () => null },
    location: { hostname: "video.example", origin: ORIGIN },
    MediaSource: FakeMediaSource,
    SourceBuffer: FakeSourceBuffer,
    URL: { createObjectURL: () => BLOB },
    sessionStorage: { getItem: key => storage.get(key) ?? null, removeItem: key => storage.delete(key) },
    setInterval: (fn, ms) => { intervals.push({ fn, ms, cleared: false }); return intervals.length; },
    clearInterval: id => { if (intervals[id - 1]) intervals[id - 1].cleared = true; },
    Date: { now: () => clock.now },
    WeakRef
  };
  runInNewContext(hookScript, context);
  const posted = [];
  const port = { postMessage: message => posted.push(JSON.parse(JSON.stringify({ ...message, bytes: undefined }))), close() {}, onmessage: null };
  windowListeners.message({ source: win, origin: ORIGIN, data: { mediaCatcher: "mse-port" }, ports: [port] });
  const tick = ms => {
    const live = intervals.filter(entry => entry.ms === ms && !entry.cleared);
    live.forEach(entry => entry.fn());
    return live.length;
  };
  const control = data => port.onmessage({ data });
  return { context, video, clock, posted, tick, control, intervals };
}

function appendData(context) {
  const mediaSource = new context.MediaSource();
  context.URL.createObjectURL(mediaSource);
  const buffer = mediaSource.addSourceBuffer('video/webm; codecs="vp9"');
  buffer.appendBuffer(new Uint8Array([1, 2, 3]));
  return buffer;
}

function startFast(options) {
  const hook = loadHook({ arm: { mode: "fast", expectedDuration: 100 }, ...options });
  assert.equal(hook.tick(500), 1, "the YouTube adjust timer runs once and then starts the fast loop");
  return hook;
}

test("unarmed pages report sessions without copying media bytes", () => {
  const { context, posted } = loadHook();
  const buffer = appendData(context);
  assert.equal(buffer.appends, 1);
  assert.ok(posted.some(message => message.type === "session" && message.duration === 100));
  assert.ok(!posted.some(message => message.type === "data" || message.type === "armed"));
});

test("armed pages copy appends and announce the token", () => {
  const { context, posted } = loadHook({ arm: { mode: "fast", expectedDuration: 100 } });
  appendData(context);
  assert.ok(posted.some(message => message.type === "armed" && message.token === "t"));
  assert.deepEqual(posted.filter(message => ["buffer", "data"].includes(message.type)).map(message => message.type), ["buffer", "data"]);
});

test("fast capture seeks just before the buffered end while paused", () => {
  const { video, tick } = startFast();
  video.bufferedEnd = 12.5;
  tick(200);
  assert.equal(video.currentTime, 12);
  assert.equal(video.paused, true);
  tick(200);
  assert.equal(video.currentTime, 12, "no repeated seek until the buffer grows");
  video.bufferedEnd = 20;
  tick(200);
  assert.equal(video.currentTime, 19.5);
});

test("fast capture waits for ads to play instead of seeking or skipping", () => {
  const ad = createVideo({ duration: 15, bufferedEnd: 10 });
  ad.paused = true;
  const { video, tick } = startFast({ video: ad });
  tick(200);
  assert.equal(video.currentTime, 0);
  assert.equal(video.paused, false, "the ad keeps playing");
});

test("a stalled buffer is nudged with muted playback and then falls back to realtime", () => {
  const { video, clock, posted, tick } = startFast();
  video.bufferedEnd = 5;
  tick(200);
  clock.now += 3100;
  tick(200);
  assert.equal(video.paused, false);
  assert.equal(video.muted, true);
  clock.now += 1600;
  tick(200);
  assert.equal(video.paused, true);
  assert.equal(video.muted, false, "the original mute state is restored");
  clock.now += 20000;
  tick(200);
  assert.ok(posted.some(message => message.type === "fast-stalled"));
  assert.equal(video.paused, false, "realtime capture plays the video");
  assert.equal(tick(200), 0, "the fast loop stops after the fallback");
});

test("reaching the end rewinds, reports fast-done, and resume restarts from a gap", () => {
  const { video, posted, tick, control } = startFast();
  video.bufferedEnd = 99.8;
  tick(200);
  assert.ok(posted.some(message => message.type === "fast-done"));
  assert.equal(video.currentTime, 0);
  assert.equal(tick(200), 0);
  video.bufferedEnd = 40;
  control({ type: "resume", from: 39 });
  assert.equal(video.currentTime, 39);
  assert.equal(tick(200), 1);
});

test("switching to realtime stops seeking and plays the video", () => {
  const { video, tick, control, posted } = startFast();
  video.bufferedEnd = 12;
  tick(200);
  control({ type: "mode", mode: "realtime" });
  assert.equal(video.paused, false);
  assert.equal(tick(200), 0);
  assert.ok(!posted.some(message => message.type === "fast-stalled"));
});

test("state reports include the capture mode and buffered end", () => {
  const { video, tick, posted } = startFast();
  video.bufferedEnd = 30;
  tick(1000);
  const state = posted.filter(message => message.type === "state").pop();
  assert.equal(state.mode, "fast");
  assert.equal(state.bufferedEnd, 30);
});

test("abort and changeType tell the recorder to restart parsing at the next element", () => {
  const { context, posted } = loadHook({ arm: { mode: "fast", expectedDuration: 100 } });
  const buffer = appendData(context);
  buffer.abort();
  buffer.changeType('video/mp4; codecs="av01.0.08M.08"');
  assert.equal(buffer.aborts, 1, "the native abort still runs");
  const resets = posted.filter(message => message.type === "reset");
  assert.deepEqual(resets.map(message => message.mimeType), ['video/webm; codecs="vp9"', 'video/mp4; codecs="av01.0.08M.08"']);
});

test("unarmed pages do not report resets", () => {
  const { context, posted } = loadHook();
  appendData(context).abort();
  assert.ok(!posted.some(message => message.type === "reset"));
});

test("fast capture also drives an MSE-backed audio element", () => {
  const audio = createVideo({ duration: 100 });
  audio.tagName = "AUDIO";
  delete audio.videoWidth;
  delete audio.videoHeight;
  const { tick } = startFast({ video: audio });
  audio.bufferedEnd = 25;
  tick(200);
  assert.equal(audio.currentTime, 24.5);
  assert.equal(audio.paused, true);
});

test("the arm flag survives page load so a site-initiated reload stays armed", () => {
  const { context, posted } = loadHook({ arm: { mode: "fast", expectedDuration: 100 } });
  assert.ok(posted.some(message => message.type === "armed"));
  assert.notEqual(context.sessionStorage.getItem("media-catcher:capture-arm"), null);
});
