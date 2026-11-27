import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect, isSegment, filename, streamIdentity, isCompletedClipHls, groupStreams, preferredPageMedia } from '../src/shared/media-utils.js';

test('classifies direct files and media responses', () => {
  assert.deepEqual(inspect('https://example.com/watch?id=1', 'video/mp4'), {
    kind: 'video', format: 'MP4', downloadable: true
  });
  assert.deepEqual(inspect('https://example.com/track.mp3?token=abc'), {
    kind: 'audio', format: 'MP3', downloadable: true
  });
  assert.equal(inspect('https://example.com/photo.jpg', 'image/jpeg'), null);
});

test('identifies segmented streams without offering a file download', () => {
  assert.deepEqual(inspect('https://example.com/master.m3u8'), {
    kind: 'stream', format: 'HLS', downloadable: false
  });
  assert.deepEqual(inspect('https://example.com/stream', 'application/dash+xml'), {
    kind: 'stream', format: 'DASH', downloadable: false
  });
  assert.deepEqual(inspect('https://usher.ttvnw.net/vod/v2/2909030414.m3u8?token=signed'), {
    kind: 'stream', format: 'HLS', downloadable: false, adaptiveMaster: true
  });
});

test('prefers the Twitch VOD master over the currently playing low-quality variant', () => {
  const master = { url: 'https://usher.ttvnw.net/vod/v2/2909030414.m3u8?token=signed', kind: 'stream', adaptiveMaster: true };
  const low = { url: 'https://cdn.example/video/360p30/index-dvr.m3u8', kind: 'stream', height: 360 };
  const direct = { url: 'https://example.com/audio.mp3', kind: 'audio' };
  assert.deepEqual(preferredPageMedia([low, direct, master], 'https://www.twitch.tv/videos/2909030414'), [direct, master]);
});

test('rejects non-network URLs and sanitizes download names', () => {
  assert.equal(inspect('blob:https://example.com/id', 'video/mp4'), null);
  assert.equal(filename({ url: 'https://example.com/video.mp4?token=1', format: 'MP4' }), 'video.mp4');
  assert.equal(filename({ url: 'https://example.com/stream', title: 'A: nice/video', format: 'MP4' }), 'A nice video.mp4');
  assert.equal(filename({ url: 'https://example.com/old.mp4', title: 'Current tab title', format: 'MP4' }, true), 'Current tab title.mp4');
});

test('does not list individual MPEG-TS or fragmented MP4 segments', () => {
  assert.equal(inspect('https://example.com/segment001.ts', 'video/mp2t'), null);
  assert.equal(inspect('https://example.com/chunk?id=1', 'video/mp2t'), null);
  assert.equal(inspect('https://example.com/part.m4s', 'video/iso.segment'), null);
  assert.equal(isSegment('https://example.com/part.m4s?token=abc'), true);
  assert.equal(inspect('https://cdn.example/videoplayback/range/0-65535/file.mp4', 'audio/mp4'), null);
  assert.equal(inspect('https://cdn.example/videoplayback?range=65536-131071', 'audio/mp4'), null);
});

test('groups HLS variants carrying the same media id', () => {
  const first = { id: 'a', url: 'https://manifest.example/api/id/video-1/itag/234/index.m3u8', kind: 'stream', format: 'HLS' };
  const second = { id: 'b', url: 'https://manifest.example/api/id/video-1/itag/270/index.m3u8', kind: 'stream', format: 'HLS' };
  const other = { id: 'c', url: 'https://manifest.example/api/id/video-2/itag/234/index.m3u8', kind: 'stream', format: 'HLS' };
  assert.equal(streamIdentity(first.url), 'id:video-1');
  const grouped = groupStreams([first, second, other]);
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0].manifestUrls, [first.url, second.url]);
  assert.equal(grouped[0].variantCount, 2);
});

test('groups completed CHZZK clip playlists without treating live streams as clips', () => {
  const base = 'https://b02-kr-smp-vod.pstatic.net/glive-clip/c/read/v2/VOD_ALPHA/glive-clip_2024_06_26_3/hls/';
  const master = `${base}master.m3u8?hdnts=token`;
  const media = `${base}media.m3u8?hdnts=token`;
  const segment = `${base}media-000001.ts?hdnts=token`;
  assert.equal(streamIdentity(master), streamIdentity(media));
  assert.equal(streamIdentity(master), streamIdentity(segment));
  assert.equal(groupStreams([
    { url: master, kind: 'stream', format: 'HLS' },
    { url: media, kind: 'stream', format: 'HLS' }
  ]).length, 1);
  assert.equal(isCompletedClipHls(media, 'https://chzzk.naver.com/clips/oSkvPgEc7j'), true);
  assert.equal(isCompletedClipHls('https://live.pstatic.net/live/channel/index.m3u8', 'https://chzzk.naver.com/live/channel'), false);
});
