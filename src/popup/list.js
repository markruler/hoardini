/* Media list rendering: page scoping, stream grouping, filters, and the area selection. */
import * as MediaUtils from "../shared/media-utils.js";
import { t } from "../shared/i18n/index.js";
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
  let empty = "none";
  if (state.selection && !scopedItems.length) empty = "selection";
  else if (scopedItems.length) empty = "filter";
  $("emptyState").querySelector("h3").textContent = t(`popup.empty.${empty}Title`);
  $("emptyState").querySelector("p").textContent = t(`popup.empty.${empty}Text`);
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
