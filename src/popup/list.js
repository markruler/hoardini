/* Media list rendering: page scoping, stream grouping, filters, and the area selection. */
import * as MediaUtils from "../shared/media-utils.js";
import { createCard } from "./cards.js";
import { state, $ } from "./state.js";

function render() {
  const selectedItems = state.selection ? state.items.filter(matchesSelection) : state.items;
  const scopedItems = MediaUtils.preferredPageMedia(selectedItems, state.currentTabUrl);
  const groupedItems = orderCapturesLast(MediaUtils.groupStreams(scopedItems));
  const counts = {
    all: groupedItems.length,
    video: groupedItems.filter(item => matchesFilter(item, "video")).length,
    audio: groupedItems.filter(item => matchesFilter(item, "audio")).length,
    stream: groupedItems.filter(item => item.kind === "stream").length
  };
  $("count").textContent = counts.all;
  for (const key of Object.keys(counts)) $(`${key}Count`).textContent = counts[key];
  const visible = groupedItems.filter(item => matchesFilter(item, state.activeFilter));
  $("selectionBar").classList.toggle("visible", Boolean(state.selection));
  $("emptyState").classList.toggle("visible", visible.length === 0);
  $("emptyState").querySelector("h3").textContent = state.selection && !scopedItems.length
    ? "선택한 영역에서 미디어를 찾지 못했습니다"
    : scopedItems.length ? "이 종류의 미디어가 없습니다" : "아직 미디어가 없습니다";
  $("emptyState").querySelector("p").textContent = state.selection && !scopedItems.length
    ? "영상을 먼저 재생한 뒤 더 넓은 상위 영역을 다시 선택해 보세요."
    : scopedItems.length
    ? "다른 종류를 선택해 감지된 미디어를 확인하세요."
    : "이 페이지에서 동영상이나 오디오를 재생하면 감지된 파일이 여기에 표시됩니다.";
  $("mediaList").replaceChildren(...visible.map(createCard));
}

/** Places playback-capture cards after files and manifests because they take real playback time. */
function orderCapturesLast(list) {
  return [...list.filter(item => item.kind !== "capture"), ...list.filter(item => item.kind === "capture")];
}

/** Returns whether an item belongs to a filter tab; playback captures count as video, or audio when audio-only. */
function matchesFilter(item, filter) {
  if (filter === "all") return true;
  if (item.kind === "capture") return filter === (item.audioOnly ? "audio" : "video");
  return item.kind === filter;
}

function matchesSelection(item) {
  if (!state.selection) return false;
  if (state.selection.matchedIds?.includes(item.id)) return true;
  if (item.frameUrl && state.selection.frameUrls?.includes(item.frameUrl)) return true;
  if ((item.frameId ?? 0) !== state.selection.frameId) return false;
  return state.selection.sourceUrls?.includes(item.url) || Boolean(item.playbackId && state.selection.playbackIds?.includes(item.playbackId));
}

export { render, orderCapturesLast, matchesFilter };
