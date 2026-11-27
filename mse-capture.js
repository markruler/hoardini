/* Incremental fMP4/WebM parsers and timeline helpers for MSE playback capture. */
const MseCapture = (() => {
  const EBML_ID = 0x1a45dfa3;
  const SEGMENT_ID = 0x18538067;
  const CLUSTER_ID = 0x1f43b675;
  const INFO_ID = 0x1549a966;
  const TRACKS_ID = 0x1654ae6b;
  const TRACK_ENTRY_ID = 0xae;
  const TRACK_TYPE_ID = 0x83;
  const TIMECODE_SCALE_ID = 0x2ad7b1;
  const CLUSTER_TIMECODE_ID = 0xe7;
  const SIMPLE_BLOCK_ID = 0xa3;
  const BLOCK_GROUP_ID = 0xa0;
  const BLOCK_ID = 0xa1;
  const BLOCK_DURATION_ID = 0x9b;
  const CLUSTER_CHILD_IDS = new Set([0xe7, 0xa3, 0xa0, 0xa7, 0xab, 0xec, 0xbf, 0x5854]);
  const DROPPED_MP4_BOXES = new Set(["styp", "sidx", "ssix", "emsg", "prft", "free", "skip"]);
  // Page data is untrusted; refuse absurd element sizes instead of buffering them in memory.
  const MAX_UNIT_BYTES = 256 * 1024 * 1024;

  function assertUnitSize(size) {
    if (size > MAX_UNIT_BYTES) throw new Error("녹화 데이터의 조각 크기가 비정상적으로 큽니다.");
  }

  /** Returns the capture container implied by a SourceBuffer MIME type. */
  function containerOf(mimeType) {
    const subtype = String(mimeType || "").toLowerCase().split(";")[0].trim().split("/")[1] || "";
    if (subtype === "webm") return "webm";
    if (subtype === "mp4") return "mp4";
    return "";
  }

  /** Returns `video` or `audio` for a SourceBuffer MIME type. */
  const VIDEO_CODECS = /^(avc[13]|hev1|hvc1|dvh[1e]|vp0?8|vp0?9|av01|bytevc1)\b/i;
  const AUDIO_CODECS = /^(mp4a|opus|vorbis|flac|ac-3|ec-3|mp3|alac|pcm)\b/i;

  /**
   * Returns `video` or `audio` for a SourceBuffer MIME type. The codecs list wins over the top-level type because some
   * players declare their audio buffer as `video/mp4; codecs="mp4a.40.2"`.
   */
  function kindOf(mimeType) {
    const text = String(mimeType || "").toLowerCase();
    const codecs = (/codecs\s*=\s*"?([^";]*)"?/.exec(text)?.[1] || "").split(",").map(codec => codec.trim()).filter(Boolean);
    if (codecs.some(codec => VIDEO_CODECS.test(codec))) return "video";
    if (codecs.length && codecs.every(codec => AUDIO_CODECS.test(codec))) return "audio";
    const type = text.split("/")[0].trim();
    return type === "video" || type === "audio" ? type : "";
  }

  /** Reads which track kinds an initialization segment really contains (MP4 `hdlr`, WebM `TrackType`). */
  function initKinds(bytes, container) {
    const kinds = { video: false, audio: false };
    if (container === "mp4") {
      for (let index = 0; index + 16 <= bytes.length; index++) {
        if (bytes[index] !== 0x68 || bytes[index + 1] !== 0x64 || bytes[index + 2] !== 0x6c || bytes[index + 3] !== 0x72) continue;
        const handler = String.fromCharCode(bytes[index + 12], bytes[index + 13], bytes[index + 14], bytes[index + 15]);
        if (handler === "vide") kinds.video = true;
        if (handler === "soun") kinds.audio = true;
      }
    } else if (container === "webm") {
      const visit = (start, end) => ebmlChildren(bytes, start, end, (id, childStart, childEnd) => {
        if (id === TRACKS_ID || id === TRACK_ENTRY_ID) visit(childStart, childEnd);
        else if (id === TRACK_TYPE_ID) {
          const type = readUint(bytes, childStart, childEnd - childStart);
          if (type === 1) kinds.video = true;
          if (type === 2) kinds.audio = true;
        }
      });
      let pos = 0;
      while (pos < bytes.length) {
        const header = readEbmlHeader(bytes, pos);
        if (!header) break;
        if (header.id === SEGMENT_ID) { pos += header.headerLength; continue; }
        if (header.unknown) break;
        const end = pos + header.headerLength + header.size;
        if (header.id === TRACKS_ID) visit(pos + header.headerLength, Math.min(end, bytes.length));
        pos = end;
      }
    }
    return kinds;
  }

  function concat(parts) {
    if (parts.length === 1) return parts[0];
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    return merged;
  }

  /** Returns a stable identity for an initialization segment. */
  function initKey(bytes, container) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      hash ^= bytes[i];
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${container}:${bytes.length}:${hash.toString(16).padStart(8, "0")}`;
  }

  /** Buffers appended chunks and exposes one contiguous view only when enough bytes exist. */
  function createAccumulator() {
    let chunks = [];
    let available = 0;
    return {
      get length() { return available; },
      push(bytes) {
        if (!bytes.length) return;
        chunks.push(bytes);
        available += bytes.length;
      },
      view() {
        if (chunks.length > 1) chunks = [concat(chunks)];
        return chunks[0] || new Uint8Array(0);
      },
      consume(count) {
        const current = this.view();
        const rest = current.subarray(count);
        chunks = rest.length ? [rest] : [];
        available = rest.length;
      }
    };
  }

  function readUint(bytes, start, length) {
    let value = 0;
    for (let i = 0; i < length; i++) value = value * 256 + bytes[start + i];
    return value;
  }

  function readEbmlId(bytes, pos) {
    if (pos >= bytes.length) return null;
    const first = bytes[pos];
    let length = 1;
    while (length <= 4 && !(first & (0x80 >> (length - 1)))) length++;
    if (length > 4) throw new Error("WebM 요소 ID가 올바르지 않습니다.");
    if (pos + length > bytes.length) return null;
    return { id: readUint(bytes, pos, length), length };
  }

  function readEbmlSize(bytes, pos) {
    if (pos >= bytes.length) return null;
    const first = bytes[pos];
    let length = 1;
    while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
    if (length > 8) throw new Error("WebM 요소 크기가 올바르지 않습니다.");
    if (pos + length > bytes.length) return null;
    let value = first & (0xff >> length);
    let unknown = value === (0xff >> length);
    for (let i = 1; i < length; i++) {
      value = value * 256 + bytes[pos + i];
      if (bytes[pos + i] !== 0xff) unknown = false;
    }
    return { value, length, unknown };
  }

  function readEbmlHeader(bytes, pos) {
    const id = readEbmlId(bytes, pos);
    if (!id) return null;
    const size = readEbmlSize(bytes, pos + id.length);
    if (!size) return null;
    return { id: id.id, headerLength: id.length + size.length, sizeLength: size.length, size: size.value, unknown: size.unknown };
  }

  function ebmlChildren(bytes, start, end, visit) {
    let pos = start;
    while (pos < end) {
      const header = readEbmlHeader(bytes, pos);
      if (!header || header.unknown) return;
      const dataStart = pos + header.headerLength;
      const dataEnd = Math.min(end, dataStart + header.size);
      visit(header.id, dataStart, dataEnd);
      pos = dataEnd;
    }
  }

  function readSignedInt16(bytes, pos) {
    const value = bytes[pos] * 256 + bytes[pos + 1];
    return value >= 0x8000 ? value - 0x10000 : value;
  }

  function blockTimecode(bytes, start, end) {
    const track = readEbmlSize(bytes, start);
    if (!track || start + track.length + 2 > end) return null;
    return readSignedInt16(bytes, start + track.length);
  }

  /** Rejects clusters whose children do not tile the cluster exactly, which signals a lost element boundary. */
  function assertClusterStructure(bytes, dataStart, dataEnd) {
    let pos = dataStart;
    while (pos < dataEnd) {
      const header = readEbmlHeader(bytes, pos);
      if (!header || header.unknown || !CLUSTER_CHILD_IDS.has(header.id)) {
        throw new Error("WebM 클러스터 구조가 올바르지 않습니다.");
      }
      pos += header.headerLength + header.size;
    }
    if (pos !== dataEnd) throw new Error("WebM 클러스터 크기가 내용과 맞지 않습니다.");
  }

  function clusterTiming(bytes, dataStart, dataEnd, timecodeScale) {
    assertClusterStructure(bytes, dataStart, dataEnd);
    let clusterTimecode = null;
    const relative = [];
    let explicitDuration = 0;
    ebmlChildren(bytes, dataStart, dataEnd, (id, start, end) => {
      if (id === CLUSTER_TIMECODE_ID) clusterTimecode = readUint(bytes, start, end - start);
      else if (id === SIMPLE_BLOCK_ID) {
        const value = blockTimecode(bytes, start, end);
        if (value !== null) relative.push(value);
      } else if (id === BLOCK_GROUP_ID) {
        let groupTimecode = null;
        let groupDuration = 0;
        ebmlChildren(bytes, start, end, (childId, childStart, childEnd) => {
          if (childId === BLOCK_ID) groupTimecode = blockTimecode(bytes, childStart, childEnd);
          else if (childId === BLOCK_DURATION_ID) groupDuration = readUint(bytes, childStart, childEnd - childStart);
        });
        if (groupTimecode !== null) {
          relative.push(groupTimecode);
          explicitDuration = Math.max(explicitDuration, groupTimecode + groupDuration);
        }
      }
    });
    if (clusterTimecode === null) throw new Error("WebM 클러스터에 시작 시각이 없습니다.");
    const unit = timecodeScale / 1e9;
    const sorted = [...new Set(relative)].sort((left, right) => left - right);
    let frameStep = 0;
    for (let i = 1; i < sorted.length; i++) {
      const step = sorted[i] - sorted[i - 1];
      if (step > 0 && (!frameStep || step < frameStep)) frameStep = step;
    }
    const last = sorted.length ? sorted[sorted.length - 1] + frameStep : 0;
    const start = clusterTimecode * unit;
    return { start, end: start + Math.max(last, explicitDuration, 0) * unit };
  }

  function writeUnknownSize(header, sizeLength) {
    const copy = header.slice();
    const sizeStart = copy.length - sizeLength;
    copy[sizeStart] = 0xff >> (sizeLength - 1);
    for (let i = 1; i < sizeLength; i++) copy[sizeStart + i] = 0xff;
    return copy;
  }

  function unknownClusterEnd(bytes, dataStart) {
    let pos = dataStart;
    while (pos < bytes.length) {
      const id = readEbmlId(bytes, pos);
      if (!id) return null;
      if (!CLUSTER_CHILD_IDS.has(id.id)) return pos;
      const header = readEbmlHeader(bytes, pos);
      if (!header) return null;
      if (header.unknown) throw new Error("크기를 알 수 없는 WebM 블록은 지원하지 않습니다.");
      if (pos + header.headerLength + header.size > bytes.length) return null;
      pos += header.headerLength + header.size;
    }
    return null;
  }

  /** Splits one SourceBuffer's WebM byte stream into init and cluster units. */
  function createWebmParser() {
    const input = createAccumulator();
    let initParts = null;
    let timecodeScale = 1e6;

    function parseTimecodeScale(bytes, start, end) {
      ebmlChildren(bytes, start, end, (id, childStart, childEnd) => {
        if (id === TIMECODE_SCALE_ID) timecodeScale = readUint(bytes, childStart, childEnd - childStart) || 1e6;
      });
    }

    function step(units, final) {
      const bytes = input.view();
      const header = readEbmlHeader(bytes, 0);
      if (!header) return false;
      if (header.id === SEGMENT_ID) {
        const segmentHeader = writeUnknownSize(bytes.subarray(0, header.headerLength), header.sizeLength);
        if (initParts) initParts.push(segmentHeader);
        input.consume(header.headerLength);
        return true;
      }
      if (header.id === CLUSTER_ID) {
        if (initParts) {
          units.push({ type: "init", bytes: concat(initParts) });
          initParts = null;
        }
        let end;
        if (header.unknown) {
          end = unknownClusterEnd(bytes, header.headerLength);
          if (end === null && final && bytes.length > header.headerLength) end = bytes.length;
          if (end === null) {
            assertUnitSize(bytes.length);
            return false;
          }
        } else {
          end = header.headerLength + header.size;
          assertUnitSize(end);
          if (bytes.length < end) return false;
        }
        const timing = clusterTiming(bytes, header.headerLength, end, timecodeScale);
        units.push({ type: "media", bytes: bytes.slice(0, end), start: timing.start, end: timing.end });
        input.consume(end);
        return true;
      }
      if (header.unknown) throw new Error("크기를 알 수 없는 WebM 요소는 지원하지 않습니다.");
      const end = header.headerLength + header.size;
      assertUnitSize(end);
      if (bytes.length < end) return false;
      if (header.id === EBML_ID) {
        initParts = [bytes.slice(0, end)];
        timecodeScale = 1e6;
      } else if (initParts) {
        if (header.id === INFO_ID) parseTimecodeScale(bytes, header.headerLength, end);
        initParts.push(bytes.slice(0, end));
      }
      input.consume(end);
      return true;
    }

    function drain(final) {
      const units = [];
      while (input.length && step(units, final)) { /* keep parsing complete elements */ }
      return units;
    }

    return {
      push(bytes) {
        input.push(bytes);
        return drain(false);
      },
      flush() { return drain(true); }
    };
  }

  function readUint32(bytes, pos) {
    return ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
  }

  function readUint64(bytes, pos) {
    return readUint32(bytes, pos) * 0x100000000 + readUint32(bytes, pos + 4);
  }

  function boxType(bytes, pos) {
    return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
  }

  function readBoxHeader(bytes, pos) {
    if (pos + 8 > bytes.length) return null;
    const size32 = readUint32(bytes, pos);
    const type = boxType(bytes, pos + 4);
    if (size32 === 1) {
      if (pos + 16 > bytes.length) return null;
      return { type, headerLength: 16, size: readUint64(bytes, pos + 8) };
    }
    if (size32 === 0) throw new Error("크기가 0인 MP4 박스는 실시간 녹화에서 지원하지 않습니다.");
    if (size32 < 8) throw new Error("MP4 박스 크기가 올바르지 않습니다.");
    return { type, headerLength: 8, size: size32 };
  }

  function mp4Children(bytes, start, end, visit) {
    let pos = start;
    while (pos + 8 <= end) {
      const header = readBoxHeader(bytes, pos);
      if (!header || pos + header.size > end) return;
      visit(header.type, pos + header.headerLength, pos + header.size);
      pos += header.size;
    }
  }

  function findBox(bytes, start, end, path) {
    let found = null;
    mp4Children(bytes, start, end, (type, childStart, childEnd) => {
      if (found || type !== path[0]) return;
      found = path.length === 1 ? { start: childStart, end: childEnd } : findBox(bytes, childStart, childEnd, path.slice(1));
    });
    return found;
  }

  function moovDefaults(bytes, start, end) {
    let timescale = 0;
    let defaultDuration = 0;
    const mdhd = findBox(bytes, start, end, ["trak", "mdia", "mdhd"]);
    if (mdhd) timescale = readUint32(bytes, mdhd.start + (bytes[mdhd.start] === 1 ? 20 : 12));
    const trex = findBox(bytes, start, end, ["mvex", "trex"]);
    if (trex) defaultDuration = readUint32(bytes, trex.start + 12);
    return { timescale: timescale || 1000, defaultDuration };
  }

  function fragmentTiming(bytes, start, end, defaults) {
    const traf = findBox(bytes, start, end, ["traf"]);
    if (!traf) throw new Error("MP4 조각에 트랙 정보가 없습니다.");
    let baseTime = null;
    let defaultDuration = defaults.defaultDuration;
    let totalDuration = 0;
    mp4Children(bytes, traf.start, traf.end, (type, boxStart) => {
      const version = bytes[boxStart];
      const flags = (bytes[boxStart + 1] << 16) | (bytes[boxStart + 2] << 8) | bytes[boxStart + 3];
      if (type === "tfhd") {
        let pos = boxStart + 8;
        if (flags & 0x1) pos += 8;
        if (flags & 0x2) pos += 4;
        if (flags & 0x8) defaultDuration = readUint32(bytes, pos);
      } else if (type === "tfdt") {
        baseTime = version === 1 ? readUint64(bytes, boxStart + 4) : readUint32(bytes, boxStart + 4);
      } else if (type === "trun") {
        const count = readUint32(bytes, boxStart + 4);
        let pos = boxStart + 8;
        if (flags & 0x1) pos += 4;
        if (flags & 0x4) pos += 4;
        const perSample = [0x100, 0x200, 0x400, 0x800].filter(flag => flags & flag).length * 4;
        if (!(flags & 0x100)) totalDuration += count * defaultDuration;
        else {
          for (let i = 0; i < count; i++) {
            totalDuration += readUint32(bytes, pos);
            pos += perSample;
          }
        }
      }
    });
    if (baseTime === null) throw new Error("MP4 조각에 시작 시각(tfdt)이 없습니다.");
    const startTime = baseTime / defaults.timescale;
    return { start: startTime, end: startTime + totalDuration / defaults.timescale };
  }

  /** Splits one SourceBuffer's fragmented MP4 byte stream into init and fragment units. */
  function createMp4Parser() {
    const input = createAccumulator();
    let ftyp = null;
    let defaults = null;
    let pendingMoof = null;

    function step(units) {
      const bytes = input.view();
      const header = readBoxHeader(bytes, 0);
      if (!header) return false;
      assertUnitSize(header.size);
      if (bytes.length < header.size) return false;
      const box = bytes.slice(0, header.size);
      if (header.type === "ftyp") ftyp = box;
      else if (header.type === "moov") {
        defaults = moovDefaults(box, header.headerLength, box.length);
        units.push({ type: "init", bytes: ftyp ? concat([ftyp, box]) : box });
        ftyp = null;
        pendingMoof = null;
      } else if (header.type === "moof") {
        if (!defaults) throw new Error("MP4 초기화 정보(moov)보다 조각이 먼저 들어왔습니다.");
        pendingMoof = { box, timing: fragmentTiming(box, header.headerLength, box.length, defaults) };
      } else if (header.type === "mdat" && pendingMoof) {
        units.push({ type: "media", bytes: concat([pendingMoof.box, box]), ...pendingMoof.timing });
        pendingMoof = null;
      } else if (!DROPPED_MP4_BOXES.has(header.type) && header.type !== "mdat") {
        pendingMoof = null;
      }
      input.consume(header.size);
      return true;
    }

    function drain() {
      const units = [];
      while (input.length && step(units)) { /* keep parsing complete boxes */ }
      return units;
    }

    return {
      push(bytes) {
        input.push(bytes);
        return drain();
      },
      flush() { return drain(); }
    };
  }

  /** Creates an incremental parser for one SourceBuffer byte stream. */
  function createTrackParser(container) {
    if (container === "webm") return createWebmParser();
    if (container === "mp4") return createMp4Parser();
    throw new Error("녹화할 수 없는 미디어 형식입니다. WebM 또는 MP4 스트림만 지원합니다.");
  }

  /** Returns whether an append begins at a top-level element where a fresh parser can safely restart. */
  function startsUnit(bytes, container) {
    if (!bytes || bytes.length < 8) return false;
    if (container === "webm") {
      const id = readUint32(bytes, 0);
      return id === CLUSTER_ID || id === EBML_ID;
    }
    if (container === "mp4") return ["ftyp", "styp", "moov", "moof", "sidx"].includes(boxType(bytes, 4));
    return false;
  }

  /**
   * Measures how much of `[0, duration]` the units cover and lists uncovered ranges.
   * `endTolerance` is how much of the tail may be missing; keep it small until the stream is known to have ended.
   */
  function coverage(units, duration, tolerance = 0.5, endTolerance = Math.max(1, tolerance)) {
    const sorted = units.map(unit => ({ start: unit.start, end: Math.max(unit.end, unit.start) }))
      .sort((left, right) => left.start - right.start);
    const merged = [];
    for (const unit of sorted) {
      const last = merged[merged.length - 1];
      if (last && unit.start <= last.end + tolerance) last.end = Math.max(last.end, unit.end);
      else merged.push({ ...unit });
    }
    const target = duration > 0 ? duration : merged.reduce((max, range) => Math.max(max, range.end), 0);
    const gaps = [];
    let cursor = 0;
    let covered = 0;
    for (const range of merged) {
      const start = Math.max(0, Math.min(target, range.start));
      const end = Math.max(0, Math.min(target, range.end));
      if (start > cursor + tolerance) gaps.push([cursor, start]);
      covered += Math.max(0, end - Math.max(start, cursor));
      cursor = Math.max(cursor, end);
    }
    if (target - cursor > endTolerance) gaps.push([cursor, target]);
    return { covered, duration: target, ratio: target ? Math.min(1, covered / target) : 0, gaps, complete: target > 0 && !gaps.length };
  }

  /** Picks the init group with the best coverage; later groups win ties. */
  function chooseGroup(entries, duration) {
    const groups = new Map();
    entries.forEach((entry, index) => {
      const group = groups.get(entry.initKey) || { initKey: entry.initKey, entries: [], lastIndex: 0 };
      group.entries.push(entry);
      group.lastIndex = index;
      groups.set(entry.initKey, group);
    });
    let best = null;
    for (const group of groups.values()) {
      const covered = coverage(group.entries, duration).covered;
      if (!best || covered > best.covered + 0.001 || (Math.abs(covered - best.covered) <= 0.001 && group.lastIndex > best.lastIndex)) {
        best = { ...group, covered };
      }
    }
    return best;
  }

  /** Sorts units by time and drops re-appended duplicates and contained overlaps. */
  function orderUnits(entries) {
    const sorted = [...entries].sort((left, right) => left.start - right.start || right.end - left.end);
    const result = [];
    let lastStart = -Infinity;
    let lastEnd = -Infinity;
    for (const entry of sorted) {
      if (entry.start <= lastStart + 0.001 || entry.end <= lastEnd + 0.001) continue;
      result.push(entry);
      lastStart = entry.start;
      lastEnd = Math.max(lastEnd, entry.end);
    }
    return result;
  }

  /** Formats seconds as m:ss or h:mm:ss for Korean UI messages. */
  function formatTime(seconds) {
    const value = Math.max(0, Math.round(seconds));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const rest = String(value % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  }

  /** Describes uncovered ranges in a short Korean list. */
  function describeGaps(gaps, limit = 3) {
    const shown = gaps.slice(0, limit).map(([start, end]) => `${formatTime(start)}~${formatTime(end)}`);
    return gaps.length > limit ? `${shown.join(", ")} 외 ${gaps.length - limit}곳` : shown.join(", ");
  }

  return { containerOf, kindOf, initKinds, initKey, createTrackParser, startsUnit, coverage, chooseGroup, orderUnits, formatTime, describeGaps };
})();

if (typeof module !== "undefined") module.exports = MseCapture;
