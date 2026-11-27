# Third-party notices

Hoardini's own source code is licensed under the MIT License (see `LICENSE`).
The distributed extension (`dist/unpacked` and the release ZIP) also bundles the
third-party components below. Because the bundled FFmpeg core is licensed under
the GNU General Public License, **the distributed extension as a whole is
provided under the terms of the GNU GPL version 2 or later**. You may still use
Hoardini's own files under the MIT License on their own.

## FFmpeg WebAssembly core (`@ffmpeg/core` 0.12.10)

- Bundled files: `ffmpeg-core.js`, `ffmpeg-core.wasm`
- License: GNU General Public License v2.0 or later (`GPL-2.0-or-later`), as
  declared by the package. The full license text is in `licenses/GPL-2.0.txt`.
- Corresponding source: <https://github.com/ffmpegwasm/ffmpeg.wasm> (tag for
  `@ffmpeg/core` v0.12.10) and the FFmpeg source it builds from,
  <https://ffmpeg.org/download.html>.
- The files are copied unmodified from the npm package
  `@ffmpeg/core@0.12.10` (`dist/esm`) by `scripts/build.ps1`.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

## FFmpeg WebAssembly JavaScript API (`@ffmpeg/ffmpeg` 0.12.15)

- Bundled into: `converter.js`, `ffmpeg-worker.js` (via esbuild)
- License: MIT, as declared by the package metadata. The npm package does not
  ship a separate license file; see the project repository,
  <https://github.com/ffmpegwasm/ffmpeg.wasm>, for the copyright notice.

## How to obtain the source of this distribution

The complete source of Hoardini, including the build script that assembles the
distribution, is available in this repository. To rebuild the exact bundle, run
`npm install` and `npm run build`.
