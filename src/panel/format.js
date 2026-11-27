/* Korean text for byte counts, durations, and segment/direct download progress (sizes are estimates). */
function formatTransferBytes(bytes) {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)}GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)}MB`;
  return `${Math.max(0, bytes / 1024).toFixed(1)}KB`;
}

function formatRemainingTime(seconds) {
  const value = Math.max(0, Math.ceil(seconds));
  if (value < 60) return `${value}초`;
  if (value < 3600) return `${Math.floor(value / 60)}분 ${value % 60}초`;
  return `${Math.floor(value / 3600)}시간 ${Math.floor((value % 3600) / 60)}분`;
}

function formatElapsedTime(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours ? `${hours}시간` : '', minutes ? `${minutes}분` : '', `${remainder}초`].filter(Boolean).join(' ');
}

function segmentDownloadDetail(stats, trackKey, label, index, count, byteLength, isMediaSegment) {
  const now = performance.now();
  stats.downloadedBytes += byteLength;
  const track = stats.tracks[trackKey];
  if (isMediaSegment) {
    track.completedSegments += 1;
    track.segmentBytes += byteLength;
  }
  stats.samples.push({ at: now, bytes: stats.downloadedBytes });
  while (stats.samples.length > 2 && stats.samples[1].at < now - 15000) stats.samples.shift();
  const baseline = stats.samples[0];
  const sampleSeconds = Math.max(0.1, (now - baseline.at) / 1000);
  const speed = Math.max(0, (stats.downloadedBytes - baseline.bytes) / sampleSeconds);
  const trackAverage = track.completedSegments ? track.segmentBytes / track.completedSegments : 0;
  const trackRemaining = trackAverage * Math.max(0, track.totalSegments - track.completedSegments);
  const allTracksEstimated = Object.values(stats.tracks).every(item => !item.totalSegments || item.completedSegments > 0);
  const estimatedRemaining = Object.values(stats.tracks).reduce((sum, item) => {
    if (!item.completedSegments) return sum;
    return sum + item.segmentBytes / item.completedSegments * Math.max(0, item.totalSegments - item.completedSegments);
  }, 0);
  const estimatedTotal = stats.downloadedBytes + estimatedRemaining;
  const metrics = [`받음 ${formatTransferBytes(stats.downloadedBytes)}`];
  if (allTracksEstimated && estimatedTotal) {
    metrics.push(`전체 예상 ${formatTransferBytes(estimatedTotal)}`, `남음 예상 ${formatTransferBytes(estimatedRemaining)}`);
  } else if (trackAverage) {
    metrics.push(`${label} 예상 ${formatTransferBytes(track.segmentBytes + trackRemaining)}`, '전체 크기 계산 중');
  } else {
    metrics.push('전체 크기 계산 중');
  }
  if (speed) {
    metrics.push(`${formatTransferBytes(speed)}/s`);
    if (allTracksEstimated && estimatedTotal) metrics.push(`예상 시간 ${formatRemainingTime(estimatedRemaining / speed)}`);
    else if (trackAverage) metrics.push(`현재 트랙 예상 시간 ${formatRemainingTime(trackRemaining / speed)}`);
  }
  return `${label} ${index}/${count}개 · ${metrics.join(' · ')}`;
}

function directDownloadDetail(receivedBytes, totalBytes) {
  const received = `${(receivedBytes / 1048576).toFixed(1)}MB`;
  if (!totalBytes) return `${received} 받는 중 · 전체 크기 알 수 없음`;
  const ratio = Math.min(1, receivedBytes / totalBytes);
  return `${Math.round(ratio * 100)}% · ${received} / ${(totalBytes / 1048576).toFixed(1)}MB`;
}

export { formatTransferBytes, formatElapsedTime, segmentDownloadDetail, directDownloadDetail };
