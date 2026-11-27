const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHls, durationSeconds, mediaTracks } = require('./stream-parser');

function tsPacket(pid, section) {
  const packet = Buffer.alloc(188, 0xff);
  packet[0] = 0x47;
  packet[1] = 0x40 | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x10;
  packet[4] = 0;
  Buffer.from(section).copy(packet, 5);
  return packet;
}

function transportStream(...streamTypes) {
  const pat = [0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00, 0, 0, 0, 0];
  const entries = streamTypes.flatMap((type, index) => [type, 0xe1, index + 1, 0xf0, 0x00]);
  const sectionLength = 9 + entries.length + 4;
  const pmt = [0x02, 0xb0 | (sectionLength >> 8), sectionLength & 0xff, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0xe1, 0x01, 0xf0, 0x00, ...entries, 0, 0, 0, 0];
  return new Uint8Array(Buffer.concat([tsPacket(0, pat), tsPacket(0x100, pmt)]));
}

test('selects the highest bitrate HLS variant and its audio group', () => {
  const text = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",URI="audio/playlist.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=400000,AUDIO="stereo"
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1400000,AUDIO="stereo"
high.m3u8`;
  assert.deepEqual(parseHls(text, 'https://example.com/master.m3u8'), {
    kind: 'master',
    variant: {
      url: 'https://example.com/high.m3u8',
      bandwidth: 1400000,
      audio: 'https://example.com/audio/playlist.m3u8'
    },
    variants: [
      { url: 'https://example.com/high.m3u8', bandwidth: 1400000, audio: 'https://example.com/audio/playlist.m3u8' },
      { url: 'https://example.com/low.m3u8', bandwidth: 400000, audio: 'https://example.com/audio/playlist.m3u8' }
    ]
  });
});

test('selects the highest Twitch rendition and keeps its quality metadata', () => {
  const playlist = parseHls(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,FRAME-RATE=30,IVS-NAME="360p"
360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6400000,RESOLUTION=1920x1080,FRAME-RATE=60,IVS-NAME="1080p60"
chunked/index.m3u8`, 'https://usher.ttvnw.net/vod/v2/2909030414.m3u8');
  assert.equal(playlist.variant.url, 'https://usher.ttvnw.net/vod/v2/chunked/index.m3u8');
  assert.equal(playlist.variant.height, 1080);
  assert.equal(playlist.variant.frameRate, 60);
  assert.equal(playlist.variant.name, '1080p60');
});

test('resolves HLS init and segments in playlist order', () => {
  const text = `#EXTM3U
#EXT-X-MAP:URI="init.mp4"
#EXTINF:4,
seg-1.m4s
#EXTINF:4,
seg-2.m4s
#EXT-X-ENDLIST`;
  assert.deepEqual(parseHls(text, 'https://example.com/path/index.m3u8'), {
    kind: 'media',
    init: 'https://example.com/path/init.mp4',
    segments: ['https://example.com/path/seg-1.m4s', 'https://example.com/path/seg-2.m4s'],
    container: 'mp4'
  });
});

test('tracks AES-128 key rotation and sequence-derived IVs', () => {
  const playlist = parseHls(`#EXTM3U
#EXT-X-MEDIA-SEQUENCE:42
#EXT-X-KEY:METHOD=AES-128,URI="key-a"
a.ts
#EXT-X-KEY:METHOD=AES-128,URI="key-b",IV=0x01
b.ts
#EXT-X-KEY:METHOD=NONE
c.ts
#EXT-X-ENDLIST`, 'https://example.com/media/index.m3u8');
  assert.deepEqual(playlist.segmentKeys, [
    { url: 'https://example.com/media/key-a', iv: '0000000000000000000000000000002a' },
    { url: 'https://example.com/media/key-b', iv: '00000000000000000000000000000001' },
    null
  ]);
});

test('accepts an HLS playlist with more than 1000 segments', () => {
  const names = Array.from({ length: 1001 }, (_, i) => `segment-${i}.ts`);
  const playlist = parseHls(`#EXTM3U\n${names.join('\n')}\n#EXT-X-ENDLIST`, 'https://example.com/index.m3u8');
  assert.equal(playlist.segments.length, 1001);
  assert.equal(playlist.segments.at(-1), 'https://example.com/segment-1000.ts');
});

test('rejects unsupported HLS encryption and live playlists', () => {
  assert.throws(() => parseHls('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"\nseg.ts\n#EXT-X-ENDLIST', 'https://example.com/a.m3u8'), /SAMPLE-AES/);
  assert.throws(() => parseHls('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://key"\nseg.ts\n#EXT-X-ENDLIST', 'https://example.com/a.m3u8'), /DRM/);
  assert.throws(() => parseHls('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXT-X-MAP:URI="init.mp4"\nseg.m4s\n#EXT-X-ENDLIST', 'https://example.com/a.m3u8'), /IV/);
  assert.throws(() => parseHls('#EXTM3U\nseg.ts', 'https://example.com/a.m3u8'), /실시간/);
});

test('allows a known completed clip playlist when its CDN omits ENDLIST', () => {
  const text = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4,\nseg.ts';
  assert.deepEqual(parseHls(text, 'https://example.com/clip.m3u8', { allowMissingEndList: true }), {
    kind: 'media', init: null, segments: ['https://example.com/seg.ts'], container: 'ts'
  });
  assert.throws(() => parseHls(text.replace('SEQUENCE:0', 'SEQUENCE:42'), 'https://example.com/live.m3u8', { allowMissingEndList: true }), /실시간/);
});

test('parses DASH ISO durations', () => {
  assert.equal(durationSeconds('PT1M30S'), 90);
  assert.equal(durationSeconds('PT2.5S'), 2.5);
});

test('detects audio-only and multiplexed MPEG-TS tracks', () => {
  assert.deepEqual(mediaTracks(transportStream(0x0f), 'ts'), { video: false, audio: true });
  assert.deepEqual(mediaTracks(transportStream(0x1b, 0x0f), 'ts'), { video: true, audio: true });
});

test('detects MP4 tracks from handler boxes', () => {
  const handler = type => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('hdlr'), Buffer.alloc(8), Buffer.from(type), Buffer.alloc(4)]);
  assert.deepEqual(mediaTracks(new Uint8Array(Buffer.concat([handler('vide'), handler('soun')])), 'mp4'), { video: true, audio: true });
});

test('detects packed HLS audio after its ID3 timestamp header', () => {
  const id3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 1, 2, 3]);
  const adts = Buffer.from([0xff, 0xf1, 0x50, 0x80]);
  assert.deepEqual(mediaTracks(new Uint8Array(Buffer.concat([id3, adts])), 'ts'), { video: false, audio: true });
});
