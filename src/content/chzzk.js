/* CHZZK clip discovery: reads the main clip's HLS URLs from the public clip card endpoints. */
import { sendMessage } from "./runtime.js";

function hlsUrlsIn(value, result = new Set()) {
  if (typeof value === "string") {
    if (/^https?:\/\/.*\.m3u8(?:\?|$)/i.test(value)) result.add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) hlsUrlsIn(entry, result);
  } else if (value && typeof value === "object") {
    for (const entry of Object.values(value)) hlsUrlsIn(entry, result);
  }
  return result;
}

async function discoverChzzkClip() {
  const pageUrl = new URL(location.href);
  const clipId = pageUrl.hostname === "chzzk.naver.com" ? pageUrl.pathname.match(/^\/clips\/([^/]+)/i)?.[1] : null;
  if (!clipId) return;
  const detailResponse = await fetch(`https://api.chzzk.naver.com/service/v1/clips/${encodeURIComponent(clipId)}/detail`, {
    credentials: "include", cache: "no-cache"
  });
  if (!detailResponse.ok) throw new Error(`CHZZK 클립 정보를 읽지 못했습니다 (HTTP ${detailResponse.status}).`);
  const detail = (await detailResponse.json())?.content;
  if (!detail?.videoId) throw new Error("CHZZK 클립의 비디오 ID를 찾지 못했습니다.");
  const params = new URLSearchParams({
    userInteraction: "true",
    seedType: "PERSONAL",
    serviceType: "CHZZK",
    seedMediaId: detail.videoId,
    mediaType: "SHORT_FORM",
    panelType: "sdk_chzzk",
    referer: pageUrl.href,
    recType: "CHZZK",
    recId: detail.recId || JSON.stringify({ seedClipUID: clipId, fromType: "GLOBAL", listType: "RECOMMEND" }),
    enableReverse: "false",
    adAllowed: "true",
    clickNsc: "chzzk_url_clip",
    clickArea: "clip_item",
    deviceType: "html5_mo",
    profileOverride: "false"
  });
  const cardResponse = await fetch(`https://creatorhub-api.naver.com/api/v7.0/clipviewer/card?${params}`, {
    credentials: "include", cache: "no-cache"
  });
  if (!cardResponse.ok) throw new Error(`CHZZK 재생 정보를 읽지 못했습니다 (HTTP ${cardResponse.status}).`);
  const card = await cardResponse.json();
  const playback = card?.body?.card?.content?.vod?.playback;
  const urls = [...hlsUrlsIn(playback)];
  if (!urls.length) throw new Error("CHZZK 메인 클립의 HLS 주소를 찾지 못했습니다.");
  await sendMessage({
    type: "PAGE_MEDIA",
    items: urls.map(url => ({
      url,
      contentType: "application/vnd.apple.mpegurl",
      title: detail.clipTitle || document.title,
      duration: Number(detail.duration) || 0,
      primaryMedia: true
    }))
  });
}

export { discoverChzzkClip };
