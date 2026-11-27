/* Shared, dependency-free media rules. */
const MediaUtils = (() => {
  const direct = new Map([
    ["mp4", "video"], ["m4v", "video"], ["webm", "video"],
    ["mov", "video"], ["ogv", "video"], ["ogg", "audio"],
    ["mp3", "audio"], ["m4a", "audio"], ["aac", "audio"],
    ["wav", "audio"], ["flac", "audio"], ["opus", "audio"]
  ]);

  function isSegment(url, contentType = "") {
    let extension = "";
    let parsed;
    try { parsed = new URL(url); extension = parsed.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || ""; }
    catch { return false; }
    const mime = String(contentType).toLowerCase().split(";")[0].trim();
    const range = parsed.searchParams.get("range") || "";
    const rangedRequest = /(?:^|\/)(?:range|bytes)\/\d+-\d+(?:\/|$)/i.test(parsed.pathname) || /^\d+-\d+$/.test(range);
    return ["ts", "m2ts", "mts", "m4s", "cmfv", "cmfa"].includes(extension) ||
      ["video/mp2t", "audio/mp2t", "video/iso.segment", "audio/iso.segment"].includes(mime) || rangedRequest;
  }

  function inspect(url, contentType = "") {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
    if (isSegment(url, contentType)) return null;
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    const extension = parsed.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
    const mime = contentType.toLowerCase().split(";")[0].trim();
    if (extension === "m3u8" || /^(application|audio)\/(vnd\.apple\.mpegurl|x-mpegurl)$/.test(mime)) {
      const adaptiveMaster = /^usher\.ttvnw\.net$/i.test(parsed.hostname) && /^\/vod\/v2\/\d+\.m3u8$/i.test(parsed.pathname);
      return adaptiveMaster
        ? { kind: "stream", format: "HLS", downloadable: false, adaptiveMaster: true }
        : { kind: "stream", format: "HLS", downloadable: false };
    }
    if (extension === "mpd" || mime === "application/dash+xml") {
      return { kind: "stream", format: "DASH", downloadable: false };
    }
    if (direct.has(extension)) {
      return { kind: direct.get(extension), format: extension.toUpperCase(), downloadable: true };
    }
    if (mime.startsWith("video/") && !mime.includes("mpegurl")) {
      return { kind: "video", format: mime.split("/")[1].toUpperCase(), downloadable: true };
    }
    if (mime.startsWith("audio/") && !mime.includes("mpegurl")) {
      return { kind: "audio", format: mime.split("/")[1].toUpperCase(), downloadable: true };
    }
    return null;
  }

  function streamIdentity(url) {
    try {
      const parsed = new URL(url);
      const match = decodeURIComponent(parsed.pathname).match(/\/id\/([^/]+)/i);
      if (match) return `id:${match[1]}`;
      const chzzkClip = decodeURIComponent(parsed.pathname).match(/^(.*\/glive-clip\/c\/read\/v2\/VOD_ALPHA\/[^/]+\/hls\/)[^/]+\.(?:m3u8|ts|m4s)$/i);
      return chzzkClip ? `chzzk-clip:${parsed.hostname}${chzzkClip[1]}` : "";
    } catch { return ""; }
  }

  function isCompletedClipHls(url, referrer = "") {
    try {
      const manifest = new URL(url);
      const page = new URL(referrer);
      return /(^|\.)pstatic\.net$/i.test(manifest.hostname) &&
        /\/glive-clip\/c\/read\/v2\/VOD_ALPHA\/[^/]+\/hls\/[^/]+\.m3u8$/i.test(decodeURIComponent(manifest.pathname)) &&
        /(^|\.)chzzk\.naver\.com$/i.test(page.hostname) && /^\/clips\/[^/]+/i.test(page.pathname);
    } catch { return false; }
  }

  function groupStreams(items) {
    const groups = new Map();
    const result = [];
    for (const item of items) {
      const identity = item.kind === "stream" && item.format === "HLS" ? streamIdentity(item.url) : "";
      if (!identity) { result.push(item); continue; }
      const key = `${item.format}:${identity}`;
      const existing = groups.get(key);
      if (existing) {
        if (!existing.manifestUrls.includes(item.url)) existing.manifestUrls.push(item.url);
        existing.variantCount = existing.manifestUrls.length;
        if (!existing.thumbnail && item.thumbnail) existing.thumbnail = item.thumbnail;
        existing.width = Math.max(existing.width || 0, item.width || 0);
        existing.height = Math.max(existing.height || 0, item.height || 0);
        continue;
      }
      const grouped = { ...item, manifestUrls: [item.url], variantCount: 1, streamIdentity: identity };
      groups.set(key, grouped);
      result.push(grouped);
    }
    return result;
  }

  function preferredPageMedia(items, pageUrl) {
    let page;
    try { page = new URL(pageUrl); } catch { return items; }
    if (/^(www\.)?twitch\.tv$/i.test(page.hostname) && /^\/videos\/\d+/i.test(page.pathname)) {
      const masters = items.filter(item => item.kind === "stream" && item.adaptiveMaster);
      if (masters.length) return items.filter(item => item.kind !== "stream" || item.adaptiveMaster);
    }
    if (page.hostname === "chzzk.naver.com" && /^\/clips\//i.test(page.pathname)) {
      const identities = flag => new Set(items.filter(item => item[flag])
        .map(item => streamIdentity(item.url)).filter(identity => identity.startsWith("chzzk-clip:")));
      const primary = identities("primaryMedia");
      const preferred = primary.size ? primary : identities("playbackActive");
      if (preferred.size) return items.filter(item => {
        const identity = streamIdentity(item.url);
        return !identity.startsWith("chzzk-clip:") || preferred.has(identity);
      });
    }
    return items;
  }

  function cleanName(value, fallback = "media") {
    const cleaned = String(value || "")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ").replace(/[. ]+$/g, "").trim();
    return cleaned.slice(0, 100) || fallback;
  }

  function filename(item, preferTitle = false) {
    let path = "";
    try { path = decodeURIComponent(new URL(item.url).pathname.split("/").pop() || ""); } catch { /* use title */ }
    const original = cleanName(path, "");
    const extension = item.format.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
    if (preferTitle && item.title) return `${cleanName(item.title)}.${extension}`;
    if (original && /\.[a-z0-9]{2,5}$/i.test(original)) return original;
    return `${cleanName(item.title || item.site || "media")}.${extension}`;
  }

  return { inspect, isSegment, cleanName, filename, streamIdentity, isCompletedClipHls, groupStreams, preferredPageMedia };
})();

if (typeof module !== "undefined") module.exports = MediaUtils;
