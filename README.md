# Hoardini

> Save videos, streams, and playback from any web page — right in your browser.

Hoardini is a Chrome (Manifest V3) extension that finds media on the page you are viewing and saves it as a single file. It downloads direct media files, merges HLS and DASH streams, and can record `blob:` playback that has no downloadable URL at all. All conversion runs locally with FFmpeg compiled to WebAssembly — nothing is uploaded to a server.

Image and audio collection tools are planned for upcoming releases.

> **Note:** The extension interface is currently available in Korean only.

## Features

- **Detects media automatically** from network responses and `<video>`, `<audio>`, and `<source>` elements, including media inside iframes.
- **Direct downloads** of regular HTTP(S) media files, with the original page's `Referer` restored when a server requires it.
- **HLS and DASH merging** into one MP4 or WebM file. Separate audio and video renditions are paired automatically, the highest-bandwidth rendition of a master playlist is selected, and standard AES-128 encrypted HLS is supported.
- **Playback capture** for players that stream through Media Source Extensions (MSE) without exposing a file or playlist URL (see below).
- **Large-file safe:** segments and output are written to the browser's private disk storage (OPFS) instead of memory, so multi-gigabyte jobs do not exhaust RAM.
- **Download queue** in the Chrome side panel: up to 10 jobs per window, processed one at a time, with progress, speed, estimated size and time, cancellation, and a copyable work log.
- **Area picker** to list only the media inside a region of the page you click.
- **Preview thumbnails** from the playing video to help tell the main video apart from ads.
- Site-specific handling for **Twitch VODs** (best-quality master playlist) and **CHZZK clips** (main clip instead of recommendations).

## Installation

Hoardini is distributed through GitHub Releases and installed as an unpacked extension.

### From a release

1. Download `Hoardini-v<version>.zip` from the [Releases](https://github.com/markruler/hoardini/releases) page and extract it.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the extracted folder.
4. Open a page with a video, start playback, and click the **Hoardini** toolbar icon.

### From source

Requires Node.js and Windows PowerShell (the build script is a `.ps1` file).

```powershell
npm install
npm run build
```

Then load either the project folder or `dist/unpacked` with **Load unpacked**. The build also produces `dist/Hoardini-v<version>.zip`.

## Usage

1. Play the media on the page, then open the Hoardini popup.
2. Click the download button on a media card. Files, streams, and captures are queued in the side panel, which opens automatically.
3. Keep the side panel open until the job completes. The file is saved to Chrome's download folder, named after the page title.

Use **새로고침** (Refresh) to rescan the page, **영역 선택** (Select area) to pick a region, and **비우기** (Clear) to reset the list.

## Playback capture

Some players fetch media through a server-driven protocol and play it from a `blob:` MediaSource, so there is no URL to download. For these pages, Hoardini shows a **재생 녹화** (playback capture) card at the end of the list.

- Hoardini reloads the tab and copies the audio and video segments the player itself appends to Media Source Extensions. It never forges requests or generates tokens; it only saves data the page actually received.
- **Fast capture** (default) keeps the video paused and repeatedly seeks to the end of the buffered range, so the player prefetches the next part without playing it. In our tests this ran several times faster than realtime; actual speed depends on your network and the site.
- Gaps are detected and re-fetched automatically. If fast capture stalls, Hoardini switches to realtime playback capture. You can also switch manually, or click **지금까지 저장** (save what is captured so far) at any time; missing ranges are listed in the log.
- Ads are never skipped. They are separate playback sessions and are excluded from the saved file.
- Segments are ordered by timestamp and de-duplicated before merging, so the saved video frames match the source frames.

## Limitations

- Live streams, DRM-protected media (EME, SAMPLE-AES), HLS byte ranges, and unusual DASH layouts are not supported.
- A 1 GB safety limit is enabled by default. You can turn it off in the side panel, but large jobs need enough free disk space, and browser and WebAssembly limits still apply.
- Size and time estimates for streams are based on segments downloaded so far and may change during a job.
- Playback capture requires a tab reload, saves the quality the server delivers (quality is locked only on supported players), and does not work for media played inside workers.
- A detected URL may still be rejected later if the server requires a login session, specific headers, or a URL that has expired.

## Privacy

Hoardini needs access to all sites to detect media requests. Detected URLs are stored only in the extension's local storage and are never sent to an external service. Diagnostic reports exclude signed URLs and tokens.

## Responsible use

Only download media you have the right to save. Respect copyright and the terms of service of the sites you visit.

## Development

```powershell
npm test        # unit tests
npm run build   # tests, syntax checks, bundling, and packaging
```

After rebuilding, reload the extension at `chrome://extensions`. If `content.js`, `mse-hook.js`, or `background.js` changed, also refresh the media page.

Optional browser checks (require Chrome at the default Windows path, plus `ffmpeg` and `ffprobe` on `PATH`):

- `node scripts/smoke-check.mjs [--direct | --separate-audio --variant | --many-segments | --cancel | ...]` exercises downloads and stream conversion.
- `node scripts/capture-check.mjs [--mp4 | --fast]` loads the unpacked extension and verifies playback capture end to end, comparing every decoded frame with the source.
- `node scripts/popup-check.mjs` checks the popup layout.

Releases follow Semantic Versioning. Repository text files use UTF-8 with LF line endings on every platform.

## License

Hoardini's source code is released under the [MIT License](LICENSE).

The distributed extension (`dist/unpacked` and release ZIPs) bundles the FFmpeg WebAssembly core (`@ffmpeg/core`), which is licensed under GPL-2.0-or-later. The distributed extension as a whole is therefore provided under the terms of the GNU GPL version 2 or later. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [licenses/](licenses/) for third-party components, source locations, and full license texts.
