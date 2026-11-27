/* Localized text for byte counts, durations, and segment/direct download progress (sizes are estimates). */
import { t } from '../shared/i18n/index.js';
function formatTransferBytes(bytes) {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)}GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)}MB`;
  return `${Math.max(0, bytes / 1024).toFixed(1)}KB`;
}

function formatRemainingTime(seconds) {
  const value = Math.max(0, Math.ceil(seconds));
  if (value < 60) return t('panel.format.seconds', { value });
  if (value < 3600) return `${t('panel.format.minutes', { value: Math.floor(value / 60) })} ${t('panel.format.seconds', { value: value % 60 })}`;
  return `${t('panel.format.hours', { value: Math.floor(value / 3600) })} ${t('panel.format.minutes', { value: Math.floor((value % 3600) / 60) })}`;
}

function formatElapsedTime(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [
    hours ? t('panel.format.hours', { value: hours }) : '',
    minutes ? t('panel.format.minutes', { value: minutes }) : '',
    t('panel.format.seconds', { value: remainder }),
  ].filter(Boolean).join(' ');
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
  const metrics = [t('panel.format.received', { size: formatTransferBytes(stats.downloadedBytes) })];
  if (allTracksEstimated && estimatedTotal) {
    metrics.push(
      t('panel.format.estimatedTotal', { size: formatTransferBytes(estimatedTotal) }),
      t('panel.format.estimatedRemaining', { size: formatTransferBytes(estimatedRemaining) }),
    );
  } else if (trackAverage) {
    metrics.push(
      t('panel.format.trackEstimate', { label, size: formatTransferBytes(track.segmentBytes + trackRemaining) }),
      t('panel.format.totalPending'),
    );
  } else {
    metrics.push(t('panel.format.totalPending'));
  }
  if (speed) {
    metrics.push(`${formatTransferBytes(speed)}/s`);
    if (allTracksEstimated && estimatedTotal) metrics.push(t('panel.format.eta', { time: formatRemainingTime(estimatedRemaining / speed) }));
    else if (trackAverage) metrics.push(t('panel.format.trackEta', { time: formatRemainingTime(trackRemaining / speed) }));
  }
  return t('panel.format.segmentProgress', { label, index, count, metrics: metrics.join(' · ') });
}

function directDownloadDetail(receivedBytes, totalBytes) {
  const received = `${(receivedBytes / 1048576).toFixed(1)}MB`;
  if (!totalBytes) return t('panel.format.directUnknown', { received });
  const ratio = Math.min(1, receivedBytes / totalBytes);
  return `${Math.round(ratio * 100)}% · ${received} / ${(totalBytes / 1048576).toFixed(1)}MB`;
}

export { formatTransferBytes, formatElapsedTime, segmentDownloadDetail, directDownloadDetail };
