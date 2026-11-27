/* Playlist parsing is kept separate so it can be tested without the extension. */
const StreamParser = (() => {
  function attributes(line) {
    const result = {};
    const text = line.slice(line.indexOf(":") + 1);
    for (const match of text.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
      result[match[1]] = match[2].replace(/^"|"$/g, "");
    }
    return result;
  }

  function parseHls(text, baseUrl, options = {}) {
    if (!text.trimStart().startsWith("#EXTM3U")) throw new Error("유효한 HLS 재생목록이 아닙니다.");
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const variants = [];
    const audioGroups = new Map();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith("#EXT-X-MEDIA:")) {
        const attrs = attributes(line);
        if (attrs.TYPE === "AUDIO" && attrs.URI) {
          const entry = { url: new URL(attrs.URI, baseUrl).href, default: attrs.DEFAULT === "YES" };
          audioGroups.set(attrs["GROUP-ID"], entry);
        }
      }
      if (line.startsWith("#EXT-X-STREAM-INF:")) {
        const attrs = attributes(line);
        const uri = lines.slice(i + 1).find(next => !next.startsWith("#"));
        const [width, height] = String(attrs.RESOLUTION || "").split("x").map(Number);
        if (uri) {
          const variant = { url: new URL(uri, baseUrl).href, bandwidth: Number(attrs.BANDWIDTH) || 0, audioGroup: attrs.AUDIO || null };
          if (width) variant.width = width;
          if (height) variant.height = height;
          const frameRate = Number(attrs["FRAME-RATE"]) || 0;
          if (frameRate) variant.frameRate = frameRate;
          const name = attrs["IVS-NAME"] || attrs.NAME || attrs["STABLE-VARIANT-ID"] || "";
          if (name) variant.name = name;
          variants.push(variant);
        }
      }
    }
    if (variants.length) {
      variants.sort((a, b) => b.bandwidth - a.bandwidth);
      const defaultAudio = [...audioGroups.values()].find(group => group.default)?.url || null;
      const resolved = variants.map(variant => {
        const result = { url: variant.url, bandwidth: variant.bandwidth, audio: audioGroups.get(variant.audioGroup)?.url || defaultAudio };
        for (const key of ["width", "height", "frameRate", "name"]) if (variant[key]) result[key] = variant[key];
        return result;
      });
      return { kind: "master", variant: resolved[0], variants: resolved };
    }

    const segments = [];
    let init = null;
    let initKey = null;
    let activeKey = null;
    let sequence = 0n;
    const segmentKeys = [];
    for (const line of lines) {
      if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
        const value = line.slice(line.indexOf(":") + 1);
        if (!/^\d+$/.test(value)) throw new Error("HLS 미디어 시퀀스 번호가 올바르지 않습니다.");
        sequence = BigInt(value);
      }
      if (line.startsWith("#EXT-X-KEY:")) {
        const attrs = attributes(line);
        if (attrs.METHOD === "NONE") activeKey = null;
        else if (attrs.METHOD === "AES-128" && (!attrs.KEYFORMAT || attrs.KEYFORMAT === "identity")) {
          if (!attrs.URI) throw new Error("HLS AES-128 키 주소가 없습니다.");
          if (attrs.IV && !/^0x[0-9a-f]{1,32}$/i.test(attrs.IV)) throw new Error("HLS AES-128 IV 값이 올바르지 않습니다.");
          activeKey = { url: new URL(attrs.URI, baseUrl).href, iv: attrs.IV ? attrs.IV.slice(2).padStart(32, "0").toLowerCase() : null };
        } else {
          throw new Error(`HLS 암호화 방식 ${attrs.METHOD || "알 수 없음"} 또는 DRM 키 형식은 지원하지 않습니다.`);
        }
      }
      if (line.startsWith("#EXT-X-BYTERANGE") || line.includes("BYTERANGE=")) {
        throw new Error("바이트 범위 HLS 스트림은 아직 지원하지 않습니다.");
      }
      if (line.startsWith("#EXT-X-MAP:")) {
        const uri = attributes(line).URI;
        if (!uri) throw new Error("HLS 초기화 세그먼트 주소가 없습니다.");
        init = new URL(uri, baseUrl).href;
        if (activeKey && !activeKey.iv) throw new Error("암호화된 HLS 초기화 세그먼트에는 IV가 필요합니다.");
        initKey = activeKey ? { ...activeKey } : null;
      }
      if (!line.startsWith("#")) {
        segments.push(new URL(line, baseUrl).href);
        segmentKeys.push(activeKey ? { url: activeKey.url, iv: activeKey.iv || sequence.toString(16).padStart(32, "0") } : null);
        sequence++;
      }
    }
    if (!segments.length) throw new Error("HLS 세그먼트를 찾지 못했습니다.");
    const startsAtBeginning = lines.includes("#EXT-X-MEDIA-SEQUENCE:0") || !lines.some(line => line.startsWith("#EXT-X-MEDIA-SEQUENCE:"));
    if (!lines.includes("#EXT-X-ENDLIST") && !(options.allowMissingEndList && startsAtBeginning)) {
      throw new Error("실시간 HLS 재생목록은 아직 지원하지 않습니다.");
    }
    const result = { kind: "media", init, segments, container: init ? "mp4" : "ts" };
    if (initKey || segmentKeys.some(Boolean)) {
      result.initKey = initKey;
      result.segmentKeys = segmentKeys;
    }
    return result;
  }

  function mp4MediaTracks(bytes) {
    const result = { video: false, audio: false };
    for (let i = 4; i + 16 < bytes.length; i++) {
      if (bytes[i] !== 0x68 || bytes[i + 1] !== 0x64 || bytes[i + 2] !== 0x6c || bytes[i + 3] !== 0x72) continue;
      const handler = String.fromCharCode(bytes[i + 12], bytes[i + 13], bytes[i + 14], bytes[i + 15]);
      if (handler === "vide") result.video = true;
      if (handler === "soun") result.audio = true;
    }
    return result;
  }

  function tsSection(bytes, wantedPid, wantedTable) {
    const firstSync = bytes.findIndex((value, index) => value === 0x47 && (index + 188 >= bytes.length || bytes[index + 188] === 0x47));
    if (firstSync < 0) return null;
    for (let packet = firstSync; packet + 188 <= bytes.length; packet += 188) {
      if (bytes[packet] !== 0x47) return null;
      const pid = ((bytes[packet + 1] & 0x1f) << 8) | bytes[packet + 2];
      const payloadStart = Boolean(bytes[packet + 1] & 0x40);
      const adaptation = (bytes[packet + 3] >> 4) & 0x03;
      if (pid !== wantedPid || !payloadStart || !(adaptation & 0x01)) continue;
      let offset = packet + 4;
      if (adaptation & 0x02) offset += 1 + bytes[offset];
      if (offset >= packet + 188) continue;
      offset += 1 + bytes[offset];
      if (offset + 3 > packet + 188 || bytes[offset] !== wantedTable) continue;
      const length = 3 + (((bytes[offset + 1] & 0x0f) << 8) | bytes[offset + 2]);
      if (offset + length <= packet + 188) return bytes.subarray(offset, offset + length);
    }
    return null;
  }

  function transportStreamMediaTracks(bytes) {
    const result = { video: false, audio: false };
    const pat = tsSection(bytes, 0, 0x00);
    if (!pat) return result;
    let pmtPid = -1;
    const patEnd = pat.length - 4;
    for (let offset = 8; offset + 4 <= patEnd; offset += 4) {
      const program = (pat[offset] << 8) | pat[offset + 1];
      if (program) { pmtPid = ((pat[offset + 2] & 0x1f) << 8) | pat[offset + 3]; break; }
    }
    if (pmtPid < 0) return result;
    const pmt = tsSection(bytes, pmtPid, 0x02);
    if (!pmt || pmt.length < 16) return result;
    const videoTypes = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0x42]);
    const audioTypes = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);
    let offset = 12 + (((pmt[10] & 0x0f) << 8) | pmt[11]);
    const end = pmt.length - 4;
    while (offset + 5 <= end) {
      const type = pmt[offset];
      const infoLength = ((pmt[offset + 3] & 0x0f) << 8) | pmt[offset + 4];
      if (videoTypes.has(type)) result.video = true;
      if (audioTypes.has(type)) result.audio = true;
      if (type === 0x06 && infoLength) {
        const descriptor = String.fromCharCode(...pmt.subarray(offset + 5, Math.min(end, offset + 5 + infoLength)));
        if (/Opus|AC-3|EAC3/.test(descriptor)) result.audio = true;
      }
      offset += 5 + infoLength;
    }
    return result;
  }

  function packedAudioOffset(bytes) {
    let offset = 0;
    if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      const size = (bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9];
      offset = 10 + size;
    }
    return offset + 1 < bytes.length && bytes[offset] === 0xff && (bytes[offset + 1] & 0xf6) === 0xf0 ? offset : -1;
  }

  function mediaInfo(bytes, container = "") {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes || 0);
    if (container === "mp4") return { ...mp4MediaTracks(bytes), container: "mp4", payloadOffset: 0 };
    const payloadOffset = packedAudioOffset(bytes);
    if (payloadOffset >= 0) return { video: false, audio: true, container: "aac", payloadOffset };
    return { ...transportStreamMediaTracks(bytes), container: "ts", payloadOffset: 0 };
  }

  function mediaTracks(bytes, container = "") {
    const { video, audio } = mediaInfo(bytes, container);
    return { video, audio };
  }

  function durationSeconds(value) {
    if (!value) return 0;
    const match = value.match(/^P(?:([\d.]+)D)?T?(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?$/);
    return match ? Number(match[1] || 0) * 86400 + Number(match[2] || 0) * 3600 + Number(match[3] || 0) * 60 + Number(match[4] || 0) : 0;
  }

  function children(element, name) {
    return [...element.children].filter(child => child.localName === name);
  }

  function child(element, name) { return children(element, name)[0] || null; }

  function baseFor(nodes, manifestUrl) {
    let base = manifestUrl;
    for (const node of nodes) {
      const baseNode = child(node, "BaseURL");
      if (baseNode) base = new URL(baseNode.textContent.trim(), base).href;
    }
    return base;
  }

  function expand(template, representation, number, time) {
    return template.replace(/\$\$|\$(RepresentationID|Bandwidth|Number|Time)(%0(\d+)d)?\$/g, (token, key, _pad, width) => {
      if (token === "$$") return "$";
      const value = { RepresentationID: representation.getAttribute("id"), Bandwidth: representation.getAttribute("bandwidth"), Number: number, Time: time }[key];
      if (value === undefined || value === null) throw new Error(`DASH 템플릿 값이 없습니다: ${key}`);
      return width ? String(value).padStart(Number(width), "0") : String(value);
    });
  }

  function dashTrack(mpd, period, adaptation, representation, manifestUrl) {
    const maxDashSegments = 50000;
    const base = baseFor([mpd, period, adaptation, representation], manifestUrl);
    const template = child(representation, "SegmentTemplate") || child(adaptation, "SegmentTemplate");
    const list = child(representation, "SegmentList") || child(adaptation, "SegmentList");
    const mime = representation.getAttribute("mimeType") || adaptation.getAttribute("mimeType") || "";
    if (list) {
      const initUrl = child(list, "Initialization")?.getAttribute("sourceURL");
      const segments = children(list, "SegmentURL").map(node => new URL(node.getAttribute("media"), base).href);
      if (!segments.length || segments.length > maxDashSegments) throw new Error("DASH 세그먼트 수를 처리할 수 없습니다.");
      return { init: initUrl ? new URL(initUrl, base).href : null, segments, container: mime.includes("webm") ? "webm" : "mp4" };
    }
    if (!template) throw new Error("이 DASH 세그먼트 형식은 지원하지 않습니다.");
    const media = template.getAttribute("media");
    if (!media) throw new Error("DASH 미디어 템플릿이 없습니다.");
    const start = Number(template.getAttribute("startNumber") || 1);
    const timescale = Number(template.getAttribute("timescale") || 1);
    const segmentDuration = Number(template.getAttribute("duration") || 0);
    const timeline = child(template, "SegmentTimeline");
    const entries = [];
    if (timeline) {
      let time = 0;
      for (const segment of children(timeline, "S")) {
        const duration = Number(segment.getAttribute("d"));
        const repeat = Number(segment.getAttribute("r") || 0);
        if (!duration || repeat < 0) throw new Error("이 DASH 타임라인은 지원하지 않습니다.");
        if (segment.hasAttribute("t")) time = Number(segment.getAttribute("t"));
        if (entries.length + repeat + 1 > maxDashSegments) throw new Error("DASH 세그먼트 수를 처리할 수 없습니다.");
        for (let i = 0; i <= repeat; i++) { entries.push({ number: start + entries.length, time }); time += duration; }
      }
    } else {
      const seconds = durationSeconds(period.getAttribute("duration") || mpd.getAttribute("mediaPresentationDuration"));
      if (!seconds || !segmentDuration) throw new Error("DASH 세그먼트 수를 계산할 수 없습니다.");
      const count = Math.ceil(seconds * timescale / segmentDuration);
      if (count > maxDashSegments) throw new Error("DASH 세그먼트 수를 처리할 수 없습니다.");
      for (let i = 0; i < count; i++) entries.push({ number: start + i, time: i * segmentDuration });
    }
    if (!entries.length) throw new Error("DASH 세그먼트 수를 처리할 수 없습니다.");
    const init = template.getAttribute("initialization");
    return {
      init: init ? new URL(expand(init, representation, start, 0), base).href : null,
      segments: entries.map(entry => new URL(expand(media, representation, entry.number, entry.time), base).href),
      container: mime.includes("webm") ? "webm" : "mp4"
    };
  }

  function parseDash(xml, manifestUrl, DOMParserClass = DOMParser) {
    const document = new DOMParserClass().parseFromString(xml, "application/xml");
    if (document.querySelector("parsererror")) throw new Error("DASH 재생목록 XML을 읽을 수 없습니다.");
    const mpd = document.documentElement;
    if (mpd.localName !== "MPD") throw new Error("유효한 DASH 재생목록이 아닙니다.");
    if (mpd.getAttribute("type") === "dynamic") throw new Error("실시간 DASH 재생목록은 아직 지원하지 않습니다.");
    if (document.getElementsByTagNameNS("*", "ContentProtection").length || document.getElementsByTagName("ContentProtection").length) {
      throw new Error("보호된 DASH 스트림은 지원하지 않습니다.");
    }
    const period = child(mpd, "Period");
    if (!period) throw new Error("DASH 재생 구간이 없습니다.");
    const tracks = { video: null, audio: null };
    for (const adaptation of children(period, "AdaptationSet")) {
      const representations = children(adaptation, "Representation");
      if (!representations.length) continue;
      const type = adaptation.getAttribute("contentType") || (adaptation.getAttribute("mimeType") || representations[0].getAttribute("mimeType") || "").split("/")[0];
      if (!(type in tracks)) continue;
      representations.sort((a, b) => Number(b.getAttribute("bandwidth") || 0) - Number(a.getAttribute("bandwidth") || 0));
      if (!tracks[type]) tracks[type] = dashTrack(mpd, period, adaptation, representations[0], manifestUrl);
    }
    if (!tracks.video && !tracks.audio) throw new Error("지원 가능한 DASH 비디오/오디오 트랙을 찾지 못했습니다.");
    return tracks;
  }

  return { parseHls, parseDash, durationSeconds, mediaTracks, mediaInfo };
})();

if (typeof module !== "undefined") module.exports = StreamParser;
if (typeof globalThis !== "undefined") globalThis.StreamParser = StreamParser;
