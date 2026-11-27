# Hoardini

> Save videos, audio, images, streams, and playback from any web page — right in your browser.

Hoardini is a Chrome (Manifest V3) extension that finds media on the page you are viewing and saves it as a single file. It downloads direct media files, merges HLS and DASH streams, and can record `blob:` playback that has no downloadable URL at all. All conversion runs locally with FFmpeg compiled to WebAssembly — nothing is uploaded to a server.

> **Language:** The interface is available in English and Korean. It follows your browser language by default; change it with the language menu at the top of the popup or the side panel.

## Features

- **Detects media automatically** from network responses and `<video>`, `<audio>`, and `<source>` elements, including media inside iframes.
- **Direct downloads** of regular HTTP(S) media files, with the original page's `Referer` restored when a server requires it.
- **HLS and DASH merging** into one MP4 or WebM file. Separate audio and video renditions are paired automatically, the highest-bandwidth rendition of a master playlist is selected, and standard AES-128 encrypted HLS is supported.
- **Playback capture** for players that stream through Media Source Extensions (MSE) without exposing a file or playlist URL (see below).
- **Large-file safe:** segments and output are written to the browser's private disk storage (OPFS) instead of memory, so multi-gigabyte jobs do not exhaust RAM.
- **Download queue** in the Chrome side panel: up to 10 jobs per window, processed one at a time, with progress, speed, estimated size and time, cancellation, and a copyable work log.
- **Image gallery** in the side panel: collects images from `<img>` (including the largest `srcset` candidate and lazy-load attributes such as `data-src`), `<picture>`, CSS backgrounds and `::before`/`::after`, inline SVG, video posters, icons, `og:image`, image links, and images the page already fetched. Filter by size and format, hide tracking pixels, select with click or Shift-click, and save the selection as individual files or one ZIP.
- **Audio** from `<audio>` elements, network responses, links to audio files, HLS, and audio-only playback capture.
- **Area picker** to list only the media inside a region of the page you click.
- **Short-form video controller** for YouTube Shorts, Instagram Reels, TikTok, and Facebook Reels: a seek bar, speed, volume, frame stepping, loop, picture-in-picture, keyboard shortcuts, and a one-click save button.
- **Preview thumbnails** from the playing video to help tell the main video apart from ads.
- Site-specific handling for **Twitch VODs** (best-quality master playlist) and **CHZZK clips** (main clip instead of recommendations).

## Installation

Hoardini is not published to a browser store. Build it from source and load it as an unpacked extension.

1. Install Node.js and use Windows PowerShell (the build script is a `.ps1` file), then run:

   ```powershell
   npm install
   npm run build
   ```

2. Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select either the project folder or `dist/unpacked`.
4. Open a page with a video, start playback, and click the **Hoardini** toolbar icon.

The build also produces `dist/Hoardini-v<version>.zip`, which you can extract and load the same way on another machine.

## Usage

1. Play the media on the page, then open the Hoardini popup.
2. Click the download button on a media card. Files, streams, and captures are queued in the side panel, which opens automatically.
3. Keep the side panel open until the job completes. The file is saved to the `Hoardini` folder inside Chrome's download folder, named after the page title.

Use **Refresh** (새로고침) to rescan the page, **Select area** (영역 선택) to pick a region, and **Clear** (비우기) to reset the list.

### Saving images

1. Click **Images** (이미지) in the popup, or open the **Images** tab in the side panel directly. Hoardini scans every frame of the current tab.
2. Narrow the list with the minimum-size and format filters. **Hide small images** (작은 이미지 숨김) is on by default and hides tracking pixels and tiny icons.
3. Select images by clicking, Shift-clicking for a range, or **Select all** (전체 선택).
4. Click **Save selected** (선택 항목 저장) to save each file under `Hoardini/<page title>/` in your download folder, or **Save as ZIP** (ZIP으로 저장) to get `Hoardini/<page title>.zip`.

Images are fetched with the original page as `Referer`, so most hotlink-protected images still save.

On Instagram, TikTok, Facebook, and YouTube Shorts you can also hover over a photo and click its **⬇ Save** (⬇ 저장) button to download that single photo in its highest available resolution, without opening the side panel. If a site refuses the direct download, use the **Images** tab instead. Video and stream jobs keep running in the **Jobs** (작업) tab while you use the gallery.

## Playback capture

Some players fetch media through a server-driven protocol and play it from a `blob:` MediaSource, so there is no URL to download. For these pages, Hoardini shows a **Playback capture** (재생 녹화) card at the end of the list.

- Hoardini reloads the tab and copies the audio and video segments the player itself appends to Media Source Extensions. It never forges requests or generates tokens; it only saves data the page actually received.
- **Fast capture** (default) keeps the video paused and repeatedly seeks to the end of the buffered range, so the player prefetches the next part without playing it. In our tests this ran several times faster than realtime; actual speed depends on your network and the site.
- Gaps are detected and re-fetched automatically. If fast capture stalls, Hoardini switches to realtime playback capture. You can also switch manually, or click **Save what's captured so far** (지금까지 저장) at any time; missing ranges are listed in the log.
- Ads are never skipped. They are separate playback sessions and are excluded from the saved file.
- Segments are ordered by timestamp and de-duplicated before merging, so the saved video frames match the source frames.
- MP4 files are written as standard (non-fragmented) MP4 with a full keyframe index, so seeking works in every player.
- Audio-only players (for example web music players that use MSE without DRM) show an **Audio capture** (오디오 녹화) card and are saved as `.webm` (Opus) or `.m4a` without re-encoding.

## Short-form video controller

On YouTube Shorts, Instagram, TikTok, and Facebook Reels, Hoardini adds a compact control bar to the video that is currently on screen. The bar is invisible and lets clicks through to the site until you hover over the video; a keyboard shortcut also shows it briefly. It follows you to the next video as you scroll, and hides when you swipe a carousel to a photo.

| Key | Action |
| --- | --- |
| `K` | Play / pause |
| `←` / `→` | Back / forward 5 seconds |
| `,` / `.` | Previous / next frame |
| `[` / `]` | Slower / faster (0.25× – 3×) |
| `M` | Mute / unmute |
| `L` | Loop on / off |
| `P` | Picture-in-picture |

- Shortcuts use physical keys, so they work with any keyboard layout or input method, and they are ignored while you type in a text field. `↑`, `↓`, and `Space` are left to the site for switching videos and pausing.
- Volume, mute, and speed carry over to the next video, even when the site mutes new videos automatically.
- **⬇ Save** (⬇ 저장) queues the current video in the side panel: a direct file is downloaded; a video played through MSE is saved with playback capture, which reloads the page, so it must run on the video's own URL (for example `/reel/…`, `/p/…`, or `/shorts/…`). In a feed, the save button offers **Open the video's page in a new tab** (새 탭에서 영상 주소 열기) when it finds the post's link, so your feed stays where it was; press save again in the new tab.
- Turn the controller off for a site with the **Controller on/off** (컨트롤러 켜짐/꺼짐) chip in the popup, or hide it on the current page with **×**.
- Regular YouTube watch pages keep YouTube's own controls; the bar appears only on Shorts.

The controller idea was inspired by [darajava/reel-control](https://github.com/darajava/reel-control) (MIT); Hoardini's implementation is its own.

## Limitations

- Live streams, DRM-protected media (EME, SAMPLE-AES), HLS byte ranges, and unusual DASH layouts are not supported.
- A 1 GB safety limit is enabled by default. You can turn it off in the side panel, but large jobs need enough free disk space, and browser and WebAssembly limits still apply.
- Size and time estimates for streams are based on segments downloaded so far and may change during a job.
- Playback capture requires a tab reload, saves the quality the server delivers (quality is locked only on supported players), and does not work for media played inside workers.
- A detected URL may still be rejected later if the server requires a login session, specific headers, or a URL that has expired.
- Site layouts change often. The control bar may overlap a site's own buttons, and a site redesign can break video detection until Hoardini is updated.
- The image gallery cannot save `blob:` images, canvas drawings, or individual sprites from a CSS sprite sheet. A ZIP holds at most 65,535 files and 4 GB.

## Privacy

Hoardini needs access to all sites to detect media requests. Detected URLs are stored only in the extension's local storage and are never sent to an external service. Diagnostic reports exclude signed URLs and tokens.

## Responsible use

Only download media you have the right to save. Respect copyright and the terms of service of the sites you visit.

## Development

```powershell
npm test        # bundle src/ into generated/ and run the unit tests
npm run lint    # ESLint
npm run build   # bundle, tests, lint, and packaging into dist/
```

Source lives in `src/` as ES modules, one folder per extension part (`background`, `content`, `reel`, `popup`, `panel`, `shared`, `ffmpeg`). The manifest loads the esbuild bundles in `generated/`, so always rebuild after editing. Then reload the extension at `chrome://extensions`, and refresh the media page if `src/content/` or `src/background/` changed.

Optional browser checks (require Chrome at the default Windows path, plus `ffmpeg` and `ffprobe` on `PATH`):

- `node scripts/smoke-check.mjs [--direct | --separate-audio --variant | --many-segments | --cancel | ...]` exercises downloads and stream conversion.
- `node scripts/capture-check.mjs [--mp4 | --fast | --audio-only | --reload]` loads the unpacked extension and verifies playback capture end to end, comparing every decoded frame with the source.
- `node scripts/gallery-check.mjs` loads the unpacked extension on a fixture page and verifies image discovery, filtering, individual saves, the ZIP, and Referer-protected images byte for byte.
- `node scripts/reel-check.mjs` routes YouTube, Instagram, TikTok, and Facebook URLs to local fixture pages (no real site is contacted) and verifies the controller overlay, shortcuts, seeking, settings persistence, saving, and site rules.
- `node scripts/popup-check.mjs` checks the popup layout.
- `node scripts/load-check.mjs` loads both the project folder and `dist/unpacked` and checks that every bundled asset is present.

Versions follow Semantic Versioning. Repository text files use UTF-8 with LF line endings on every platform.

## License

Hoardini's source code is released under the [MIT License](LICENSE).

The distributed extension (`dist/unpacked` and the built ZIP) bundles the FFmpeg WebAssembly core (`@ffmpeg/core`), which is licensed under GPL-2.0-or-later. The distributed extension as a whole is therefore provided under the terms of the GNU GPL version 2 or later. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [licenses/](licenses/) for third-party components, source locations, and full license texts.
