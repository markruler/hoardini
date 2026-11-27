/* Image discovery for the Hoardini gallery; injected into page frames and also loaded by Node tests. */
var HoardiniImageScan = globalThis.HoardiniImageScan || (() => {
  const EXTENSION_TYPES = new Map([
    ["jpg", "jpg"], ["jpeg", "jpg"], ["jpe", "jpg"], ["jfif", "jpg"], ["pjpeg", "jpg"],
    ["png", "png"], ["apng", "png"], ["gif", "gif"], ["webp", "webp"], ["avif", "avif"],
    ["svg", "svg"], ["bmp", "bmp"], ["ico", "ico"], ["cur", "ico"], ["tif", "tiff"], ["tiff", "tiff"], ["heic", "heic"]
  ]);
  const MIME_TYPES = new Map([
    ["image/jpeg", "jpg"], ["image/pjpeg", "jpg"], ["image/jpg", "jpg"], ["image/png", "png"], ["image/apng", "png"],
    ["image/gif", "gif"], ["image/webp", "webp"], ["image/avif", "avif"], ["image/svg+xml", "svg"],
    ["image/bmp", "bmp"], ["image/x-icon", "ico"], ["image/vnd.microsoft.icon", "ico"], ["image/tiff", "tiff"], ["image/heic", "heic"]
  ]);
  const FORMAT_PARAMS = ["format", "fm", "f", "ext", "type"];
  const LAZY_ATTRIBUTES = ["data-src", "data-original", "data-lazy-src", "data-lazy", "data-url", "data-full", "data-zoom-image"];
  const LAZY_SRCSET_ATTRIBUTES = ["data-srcset", "data-lazy-srcset"];
  const CSS_PROPERTIES = ["background-image", "border-image-source", "list-style-image", "mask-image", "-webkit-mask-image", "content"];
  const MAX_ITEMS = 2000;
  const MAX_STYLED_ELEMENTS = 5000;
  const MAX_IMAGE_LINKS = 200;
  const MAX_INLINE_SVGS = 300;
  const MAX_INLINE_SVG_BYTES = 200 * 1024;

  /** Resolves an image reference to an absolute http(s) URL or a data:image URL, or returns an empty string. */
  function normalizeUrl(value, base) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed) return "";
    if (/^data:/i.test(trimmed)) return /^data:image\//i.test(trimmed) ? trimmed : "";
    try {
      const url = new URL(trimmed, base);
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  /** Parses a srcset attribute into candidates; commas inside data: URLs are preserved. */
  function parseSrcset(value, base) {
    const text = String(value || "");
    const candidates = [];
    let index = 0;
    while (index < text.length) {
      while (index < text.length && /[\s,]/.test(text[index])) index++;
      if (index >= text.length) break;
      let start = index;
      while (index < text.length && !/\s/.test(text[index])) index++;
      let url = text.slice(start, index);
      let descriptor = "";
      if (url.endsWith(",")) url = url.replace(/,+$/, "");
      else {
        start = index;
        let depth = 0;
        while (index < text.length) {
          const character = text[index];
          if (character === "(") depth++;
          else if (character === ")") depth = Math.max(0, depth - 1);
          else if (character === "," && depth === 0) break;
          index++;
        }
        descriptor = text.slice(start, index).trim();
      }
      const normalized = normalizeUrl(url, base);
      if (!normalized) continue;
      const width = /(?:^|\s)(\d+(?:\.\d+)?)w(?:\s|$)/i.exec(descriptor);
      const density = /(?:^|\s)(\d+(?:\.\d+)?)x(?:\s|$)/i.exec(descriptor);
      candidates.push({
        url: normalized,
        width: width ? Number(width[1]) : 0,
        density: density ? Number(density[1]) : (width ? 0 : 1)
      });
    }
    return candidates;
  }

  /** Picks the highest-resolution srcset candidate, preferring width descriptors when present. */
  function bestSrcsetCandidate(value, base) {
    const candidates = parseSrcset(value, base);
    if (!candidates.length) return null;
    const useWidth = candidates.some(candidate => candidate.width > 0);
    const score = candidate => (useWidth ? candidate.width : candidate.density);
    return candidates.reduce((best, candidate) => (score(candidate) > score(best) ? candidate : best));
  }

  function unescapeCss(value) {
    return value.replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_, escaped) => {
      if (/^[0-9a-f]/i.test(escaped)) return String.fromCodePoint(Number.parseInt(escaped.trim(), 16));
      return escaped;
    });
  }

  /** Extracts the URLs inside every url(...) of a CSS value. */
  function cssUrls(value, base) {
    const urls = [];
    const pattern = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|((?:[^)\s\\]|\\.)*))\s*\)/gi;
    let match;
    while ((match = pattern.exec(String(value || ""))) !== null) {
      const raw = match[1] ?? match[2] ?? match[3] ?? "";
      const normalized = normalizeUrl(unescapeCss(raw), base);
      if (normalized) urls.push(normalized);
    }
    return urls;
  }

  /** Classifies an image as jpg/png/gif/webp/avif/svg/bmp/ico/tiff/heic or `other`. */
  function imageType(url, mime = "") {
    const cleanMime = String(mime || "").toLowerCase().split(";")[0].trim();
    if (MIME_TYPES.has(cleanMime)) return MIME_TYPES.get(cleanMime);
    const dataMime = /^data:([^;,]+)/i.exec(String(url || ""));
    if (dataMime) return MIME_TYPES.get(dataMime[1].toLowerCase()) || "other";
    try {
      const parsed = new URL(url);
      const extension = parsed.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
      if (EXTENSION_TYPES.has(extension)) return EXTENSION_TYPES.get(extension);
      for (const name of FORMAT_PARAMS) {
        const format = (parsed.searchParams.get(name) || "").toLowerCase();
        if (EXTENSION_TYPES.has(format)) return EXTENSION_TYPES.get(format);
      }
    } catch { /* fall through */ }
    return "other";
  }

  /** Merges duplicate URLs, keeping the largest known dimensions and every discovery source. */
  function dedupe(items) {
    const byUrl = new Map();
    for (const item of items) {
      const existing = byUrl.get(item.url);
      if (!existing) {
        byUrl.set(item.url, { ...item, sources: [...new Set([item.source, ...(item.sources || [])].filter(Boolean))] });
        continue;
      }
      existing.width = Math.max(existing.width || 0, item.width || 0);
      existing.height = Math.max(existing.height || 0, item.height || 0);
      if (!existing.alt && item.alt) existing.alt = item.alt;
      for (const source of [item.source, ...(item.sources || [])]) {
        if (source && !existing.sources.includes(source)) existing.sources.push(source);
      }
    }
    return [...byUrl.values()];
  }

  function cleanFileName(value) {
    return String(value || "")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(0, 80);
  }

  /** Suggests a safe file name (with extension) for an image item. */
  function suggestName(item, index, mime = "") {
    const type = imageType(item.url, mime);
    const extension = type === "other" ? "img" : type;
    let base = "";
    if (!/^data:/i.test(item.url)) {
      try {
        const segment = decodeURIComponent(new URL(item.url).pathname.split("/").pop() || "");
        base = cleanFileName(segment.replace(/\.[a-z0-9]{1,5}$/i, ""));
      } catch { base = ""; }
    }
    if (!base || /^[a-f0-9]{24,}$/i.test(base)) base = `${item.source === "svg" ? "inline-svg" : "image"}-${String(index + 1).padStart(3, "0")}`;
    return `${base}.${extension}`;
  }

  function serializeSvg(svg, view) {
    const clone = svg.cloneNode(true);
    if (!clone.getAttribute("xmlns")) clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const text = new view.XMLSerializer().serializeToString(clone);
    if (text.length > MAX_INLINE_SVG_BYTES) return "";
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  }

  /** Scans one document (one frame) and returns its images. */
  function scanDocument(doc, view) {
    const base = doc.baseURI;
    const frameUrl = view.location.href;
    const found = [];
    const add = (value, source, extra = {}) => {
      const url = normalizeUrl(value, base);
      if (!url) return;
      found.push({ url, source, width: extra.width || 0, height: extra.height || 0, alt: String(extra.alt || "").slice(0, 120), frameUrl });
    };
    const addSrcset = (value, source) => {
      const best = bestSrcsetCandidate(value, base);
      if (best) add(best.url, source, { width: best.width });
    };

    for (const image of doc.images) {
      const size = { width: image.naturalWidth || 0, height: image.naturalHeight || 0, alt: image.alt };
      add(image.currentSrc || image.getAttribute("src") || "", "img", size);
      addSrcset(image.getAttribute("srcset"), "srcset");
      for (const attribute of LAZY_ATTRIBUTES) add(image.getAttribute(attribute) || "", "lazy", { alt: image.alt });
      for (const attribute of LAZY_SRCSET_ATTRIBUTES) addSrcset(image.getAttribute(attribute), "lazy");
    }
    for (const source of doc.querySelectorAll("picture source[srcset], source[data-srcset]")) {
      addSrcset(source.getAttribute("srcset") || source.getAttribute("data-srcset"), "picture");
    }
    for (const video of doc.querySelectorAll("video[poster]")) add(video.getAttribute("poster"), "poster");
    for (const link of doc.querySelectorAll("link[rel][href]")) {
      if (/(^|\s)(icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon|image_src)(\s|$)/i.test(link.getAttribute("rel"))) add(link.getAttribute("href"), "icon");
    }
    for (const meta of doc.querySelectorAll('meta[property="og:image"], meta[property="og:image:url"], meta[name="twitter:image"], meta[property="twitter:image"]')) {
      add(meta.getAttribute("content"), "meta");
    }
    let links = 0;
    for (const anchor of doc.querySelectorAll("a[href]")) {
      if (links >= MAX_IMAGE_LINKS) break;
      const url = normalizeUrl(anchor.getAttribute("href"), base);
      if (!url || /^data:/i.test(url) || imageType(url) === "other") continue;
      links++;
      add(url, "link");
    }
    const elements = doc.querySelectorAll("*");
    const styled = Math.min(elements.length, MAX_STYLED_ELEMENTS);
    for (let index = 0; index < styled; index++) {
      const element = elements[index];
      for (const pseudo of [null, "::before", "::after"]) {
        let style;
        try { style = view.getComputedStyle(element, pseudo); } catch { continue; }
        for (const property of CSS_PROPERTIES) {
          const value = style.getPropertyValue(property);
          if (value && value !== "none" && value.includes("url(")) {
            for (const url of cssUrls(value, base)) add(url, pseudo ? "pseudo" : "css");
          }
        }
      }
    }
    let svgs = 0;
    for (const svg of doc.querySelectorAll("svg")) {
      if (svgs >= MAX_INLINE_SVGS) break;
      if (svg.parentElement?.closest("svg")) continue;
      const rect = svg.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      svgs++;
      add(serializeSvg(svg, view), "svg", { width: Math.round(rect.width), height: Math.round(rect.height) });
    }
    for (const entry of view.performance?.getEntriesByType?.("resource") || []) {
      // Failed requests (e.g. the browser's automatic /favicon.ico probe) stay in the timeline; skip them.
      if (entry.responseStatus >= 400) continue;
      if (imageType(entry.name) !== "other") add(entry.name, "resource");
    }
    return { frameUrl, title: doc.title, items: dedupe(found).slice(0, MAX_ITEMS) };
  }

  return { normalizeUrl, parseSrcset, bestSrcsetCandidate, cssUrls, imageType, dedupe, suggestName, scanDocument, MAX_ITEMS };
})();
globalThis.HoardiniImageScan = HoardiniImageScan;

if (typeof module !== "undefined") module.exports = HoardiniImageScan;
