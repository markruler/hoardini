import test from "node:test";
import assert from "node:assert/strict";
import * as MseCapture from "../src/shared/mse-capture.js";

function idBytes(id) {
  const bytes = [];
  for (let value = id; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff);
  return bytes;
}

function ebml(id, data, { unknownSize = false } = {}) {
  const payload = Array.isArray(data) ? data : [...data];
  const size = unknownSize
    ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
    : [0x10, (payload.length >>> 16) & 0xff, (payload.length >>> 8) & 0xff, payload.length & 0xff];
  return [...idBytes(id), ...size, ...(unknownSize ? [] : payload)];
}

function simpleBlock(relative) {
  return ebml(0xa3, [0x81, (relative >> 8) & 0xff, relative & 0xff, 0x80, 0xaa, 0xbb]);
}

function cluster(timecode, relatives, options) {
  const body = [...ebml(0xe7, [(timecode >> 8) & 0xff, timecode & 0xff]), ...relatives.flatMap(simpleBlock)];
  return options?.unknownSize ? [...ebml(0x1f43b675, [], options), ...body] : ebml(0x1f43b675, body);
}

function webmInit() {
  const info = ebml(0x1549a966, ebml(0x2ad7b1, [0x0f, 0x42, 0x40]));
  const tracks = ebml(0x1654ae6b, ebml(0xae, ebml(0xd7, [1])));
  return [...ebml(0x1a45dfa3, ebml(0x4282, [...Buffer.from("webm")])), ...ebml(0x18538067, [...info, ...tracks]).slice(0, 8), ...info, ...tracks];
}

function splitBytes(bytes, size) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += size) chunks.push(Uint8Array.from(bytes.slice(offset, offset + size)));
  return chunks;
}

function parseAll(parser, chunks) {
  const units = [];
  for (const chunk of chunks) units.push(...parser.push(chunk));
  units.push(...parser.flush());
  return units;
}

function u32(value) {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function box(type, payload) {
  return [...u32(payload.length + 8), ...Buffer.from(type), ...payload];
}

function fullBox(type, version, flags, payload) {
  return box(type, [version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff, ...payload]);
}

function mp4Init(timescale) {
  const mdhd = fullBox("mdhd", 0, 0, [...u32(0), ...u32(0), ...u32(timescale), ...u32(0), 0, 0, 0, 0]);
  const trak = box("trak", box("mdia", mdhd));
  const trex = fullBox("trex", 0, 0, [...u32(1), ...u32(1), ...u32(0), ...u32(0), ...u32(0)]);
  return [...box("ftyp", [...Buffer.from("isom"), ...u32(0)]), ...box("moov", [...trak, ...box("mvex", trex)])];
}

function mp4Fragment(baseTime, sampleDuration, sampleCount) {
  const tfhd = fullBox("tfhd", 0, 0x8, [...u32(1), ...u32(sampleDuration)]);
  const tfdt = fullBox("tfdt", 1, 0, [...u32(0), ...u32(baseTime)]);
  const trun = fullBox("trun", 0, 0, u32(sampleCount));
  return [...box("moof", box("traf", [...tfhd, ...tfdt, ...trun])), ...box("mdat", [1, 2, 3, 4])];
}

test("mime helpers detect capture container and track kind", () => {
  assert.equal(MseCapture.containerOf('video/webm; codecs="vp9"'), "webm");
  assert.equal(MseCapture.containerOf('audio/mp4; codecs="mp4a.40.2"'), "mp4");
  assert.equal(MseCapture.containerOf("video/mp2t"), "");
  assert.equal(MseCapture.kindOf('audio/webm; codecs="opus"'), "audio");
  assert.equal(MseCapture.kindOf("application/octet-stream"), "");
});

test("webm parser splits partial appends into init and timed clusters", () => {
  const stream = [...webmInit(), ...cluster(0, [0, 500]), ...cluster(1000, [0, 500])];
  const units = parseAll(MseCapture.createTrackParser("webm"), splitBytes(stream, 7));
  assert.deepEqual(units.map(unit => unit.type), ["init", "media", "media"]);
  assert.deepEqual(units.slice(1).map(unit => [unit.start, unit.end]), [[0, 1], [1, 2]]);
  const segmentStart = units[0].bytes.indexOf(0x18);
  assert.deepEqual([...units[0].bytes.subarray(segmentStart, segmentStart + 8)], [0x18, 0x53, 0x80, 0x67, 0x1f, 0xff, 0xff, 0xff]);
});

test("webm parser closes unknown-size clusters at the next cluster and on flush", () => {
  const stream = [...webmInit(), ...cluster(0, [0, 40], { unknownSize: true }), ...cluster(80, [0, 40], { unknownSize: true })];
  const parser = MseCapture.createTrackParser("webm");
  const beforeFlush = splitBytes(stream, 5).flatMap(chunk => parser.push(chunk));
  assert.deepEqual(beforeFlush.map(unit => unit.type), ["init", "media"]);
  const flushed = parser.flush();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].start, 0.08);
});

test("mp4 parser emits init and timed fragments from partial appends", () => {
  const stream = [...mp4Init(1000), ...mp4Fragment(2000, 500, 2), ...mp4Fragment(3000, 500, 2)];
  const units = parseAll(MseCapture.createTrackParser("mp4"), splitBytes(stream, 11));
  assert.deepEqual(units.map(unit => unit.type), ["init", "media", "media"]);
  assert.equal(Buffer.from(units[0].bytes.subarray(4, 8)).toString(), "ftyp");
  assert.deepEqual(units.slice(1).map(unit => [unit.start, unit.end]), [[2, 3], [3, 4]]);
});

test("unsupported capture containers fail with a Korean message", () => {
  assert.throws(() => MseCapture.createTrackParser("mp2t"), /WebM 또는 MP4/);
});

test("coverage reports gaps and completion", () => {
  const partial = MseCapture.coverage([{ start: 0, end: 4 }, { start: 6, end: 10 }], 12);
  assert.deepEqual(partial.gaps, [[4, 6], [10, 12]]);
  assert.equal(partial.complete, false);
  assert.equal(partial.covered, 8);
  const full = MseCapture.coverage([{ start: 4, end: 8 }, { start: 0, end: 4.2 }, { start: 8.1, end: 11.6 }], 12);
  assert.equal(full.complete, true);
  assert.equal(MseCapture.describeGaps(partial.gaps), "0:04~0:06, 0:10~0:12");
});

test("orderUnits sorts by time and removes re-appended duplicates", () => {
  const ordered = MseCapture.orderUnits([
    { start: 4, end: 8, offset: 3 },
    { start: 0, end: 4, offset: 1 },
    { start: 4, end: 8, offset: 9 },
    { start: 5, end: 6, offset: 10 },
    { start: 8, end: 12, offset: 2 }
  ]);
  assert.deepEqual(ordered.map(entry => entry.offset), [1, 3, 2]);
});

test("chooseGroup keeps the init group that covers the most time", () => {
  const entries = [
    { initKey: "low", start: 0, end: 2 },
    { initKey: "high", start: 0, end: 5 },
    { initKey: "high", start: 5, end: 10 },
    { initKey: "low", start: 10, end: 11 }
  ];
  assert.equal(MseCapture.chooseGroup(entries, 12).initKey, "high");
  assert.equal(MseCapture.chooseGroup([{ initKey: "a", start: 0, end: 1 }, { initKey: "b", start: 0, end: 1 }], 1).initKey, "b");
});

test("initKey is stable for identical init bytes", () => {
  const bytes = Uint8Array.from([1, 2, 3, 4]);
  assert.equal(MseCapture.initKey(bytes, "webm"), MseCapture.initKey(Uint8Array.from(bytes), "webm"));
  assert.notEqual(MseCapture.initKey(bytes, "webm"), MseCapture.initKey(Uint8Array.from([1, 2, 3, 5]), "webm"));
});

test("parsers reject absurd unit sizes instead of buffering them", () => {
  const hugeBox = [0xff, 0xff, 0xff, 0xff, ...Buffer.from("mdat")];
  assert.throws(() => MseCapture.createTrackParser("mp4").push(Uint8Array.from(hugeBox)), /비정상적으로 큽니다/);
  const hugeCluster = [0x1f, 0x43, 0xb6, 0x75, 0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe];
  assert.throws(() => MseCapture.createTrackParser("webm").push(Uint8Array.from(hugeCluster)), /비정상적으로 큽니다/);
});

test("startsUnit recognises appends that begin at a top-level element", () => {
  const cluster = Uint8Array.from([0x1f, 0x43, 0xb6, 0x75, 0x10, 0, 0, 1, 0]);
  const midCluster = Uint8Array.from([0xa3, 0x81, 0, 0, 0x80, 1, 2, 3, 4]);
  assert.equal(MseCapture.startsUnit(cluster, "webm"), true);
  assert.equal(MseCapture.startsUnit(Uint8Array.from(webmInit()), "webm"), true);
  assert.equal(MseCapture.startsUnit(midCluster, "webm"), false);
  assert.equal(MseCapture.startsUnit(Uint8Array.from(mp4Fragment(0, 10, 1)), "mp4"), true);
  assert.equal(MseCapture.startsUnit(Uint8Array.from(mp4Fragment(0, 10, 1)).subarray(8), "mp4"), false);
});

test("webm parser rejects a cluster whose declared size swallowed the next element", () => {
  const partial = cluster(0, [0, 500]).slice(0, 20);
  const corrupted = [...partial, ...webmInit()];
  const declared = cluster(0, [0, 500]).length - 8;
  const parser = MseCapture.createTrackParser("webm");
  parser.push(Uint8Array.from(webmInit()));
  const filler = new Array(Math.max(0, declared + 8 - corrupted.length)).fill(0xec);
  assert.throws(() => parser.push(Uint8Array.from([...corrupted, ...filler])), /WebM (클러스터|요소 ID)/);
});

test("coverage keeps the tail strict until the caller allows a larger end tolerance", () => {
  const units = [{ start: 0, end: 5 }];
  assert.equal(MseCapture.coverage(units, 5.6, 0.5, 0.1).complete, false, "0.6 s missing at the end mid-stream");
  assert.equal(MseCapture.coverage(units, 5.6, 0.5, 1).complete, true, "allowed once the stream has ended");
  assert.equal(MseCapture.coverage([{ start: 0, end: 5.95 }], 6, 0.5, 0.1).complete, true);
});

test("kindOf trusts the codecs list over a misleading top-level type", () => {
  assert.equal(MseCapture.kindOf('video/mp4; codecs="mp4a.40.2"'), "audio");
  assert.equal(MseCapture.kindOf('video/webm; codecs="opus"'), "audio");
  assert.equal(MseCapture.kindOf('video/mp4; codecs="avc1.64001f,mp4a.40.2"'), "video", "muxed buffers are video");
  assert.equal(MseCapture.kindOf('video/mp4; codecs="hvc1.1.6.L93.B0"'), "video");
  assert.equal(MseCapture.kindOf("audio/mp4"), "audio");
  assert.equal(MseCapture.kindOf("video/mp4"), "video");
});

test("initKinds reads track kinds from MP4 hdlr boxes and WebM TrackType", () => {
  const hdlr = type => fullBox("hdlr", 0, 0, [...u32(0), ...Buffer.from(type), ...u32(0), ...u32(0), ...u32(0), 0]);
  const soundInit = Uint8Array.from([...box("ftyp", [...Buffer.from("isom"), ...u32(0)]), ...box("moov", box("trak", box("mdia", hdlr("soun"))))]);
  assert.deepEqual(MseCapture.initKinds(soundInit, "mp4"), { video: false, audio: true });
  const muxedInit = Uint8Array.from(box("moov", [...box("trak", box("mdia", hdlr("vide"))), ...box("trak", box("mdia", hdlr("soun")))]));
  assert.deepEqual(MseCapture.initKinds(muxedInit, "mp4"), { video: true, audio: true });
  const entry = type => ebml(0xae, [...ebml(0xd7, [1]), ...ebml(0x83, [type])]);
  const webm = type => Uint8Array.from([...ebml(0x1a45dfa3, ebml(0x4282, [...Buffer.from("webm")])), 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...ebml(0x1654ae6b, entry(type))]);
  assert.deepEqual(MseCapture.initKinds(webm(2), "webm"), { video: false, audio: true });
  assert.deepEqual(MseCapture.initKinds(webm(1), "webm"), { video: true, audio: false });
});
