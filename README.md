# leyla-audio-decode

Decode DTS, DTS-HD MA and Dolby TrueHD in the browser, in a Worker or in
Node. Browsers can't play these formats; with this module a web player can
play the original track of a Blu-ray rip without a server converting it.

It is FFmpeg's own `dca`, `truehd` and `mlp` decoders compiled to
WebAssembly, as one ES module (about 420 KB gzipped, WASM inlined),
LGPL-2.1-or-later. DTS-HD MA's lossless layer and TrueHD come out
bit-exact. Built for [Leyla](https://leyla.media), usable by anyone.

## Install

```sh
npm install github:tropicalthink/leyla-audio-decode#v1.0.0
```

Or with no build step, straight from a CDN:

```js
import { createDecoder } from 'https://cdn.jsdelivr.net/gh/tropicalthink/leyla-audio-decode@v1.0.0/index.js'
```

## Use

One decoder per stream. Give it one frame at a time (an MP4 sample from
the file's `dtsc`/`dtsh`/`dtsl` or `mlpa` track, or one frame of a raw
`.dts` / `.thd` stream); it returns planar float PCM and the channel
layout.

```js
import { createDecoder } from 'leyla-audio-decode'

const decoder = await createDecoder('truehd') // or 'dts'; { coreOnly: true } skips DTS-HD MA's lossless layer
for (const frame of frames) {
  const { channels, sampleRate, layout } = decoder.decode(frame)
  // channels: Float32Array[] (one per channel), layout: ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', ...]
}
decoder.free()
```

Play it with Web Audio:

```js
const ctx = new AudioContext({ sampleRate })
const buffer = ctx.createBuffer(channels.length, channels[0].length, sampleRate)
channels.forEach((data, c) => buffer.copyToChannel(data, c))
const source = ctx.createBufferSource()
source.buffer = buffer
source.connect(ctx.destination)
source.start()
```

For a video player, decode in a Worker and either play the PCM with an
AudioWorklet clocked to the video, or encode it to FLAC or Opus with
WebCodecs' `AudioEncoder` and append it to a Media Source Extensions
buffer, which keeps it in sync with the picture. A TrueHD decoder keeps
state between access units and starts at the first major sync; after a seek,
`free()` it and create a new one.

## Where it fits

- Web players and media servers' web clients (hls.js, Shaka, Video.js or
  your own MSE player): play DTS and TrueHD tracks without server
  transcoding, so a Raspberry Pi or a NAS can serve them.
- Electron and other desktop web apps.
- Tools that look at a file without uploading it: channel layout, levels,
  a preview of a rip, all in the browser.
- Node scripts that need PCM from DTS or TrueHD without an ffmpeg binary.

`./raw` exports the Emscripten module itself
(`dist/leyla-audio-decode.d.ts` has its functions) if you want to manage
the WASM memory yourself.

## Test

```sh
test/make-fixtures.sh   # needs ffmpeg: a 1 kHz tone in 5.1 as DTS and TrueHD
npm test
```

## Why it exists

- No other package decodes TrueHD.
- `@audio/decode-dts` wraps libdca (GPL, core only, no lossless layer).
- Neither reports the decoder's channel layout, and neither codec can be
  labelled from its MP4 sample entry. `glue.c` exposes it.

## Pinned inputs

| Input | Value |
|---|---|
| FFmpeg | tag `n7.1.5`, <https://git.ffmpeg.org/ffmpeg.git> |
| Emscripten | Docker image `emscripten/emsdk:4.0.15` |
| Configure | `--disable-everything --enable-decoder=dca,truehd,mlp --enable-parser=dca,mlp`, no `--enable-gpl` / `--enable-nonfree` |

## Output

| | |
|---|---|
| File | `dist/leyla-audio-decode.js` |
| sha256 | `a75987cc0eea4fca0027d961a134b1e68bca19b47eb16d8c26c3a65cb94c68e8` |

## Rebuilding and replacing

```sh
./build.sh
```

It prints the new file's sha256 and gzip size. The module in `dist/` is the build this repo ships (and Leyla uses). Rebuilding with the
pinned inputs gives the same bytes (`SOURCE_DATE_EPOCH=0`, path prefixes mapped); checked on 2026-11-17. To replace the module
in a running deployment, as the LGPL allows, build your own with this script
(or any FFmpeg build exposing `glue.c`'s functions) and substitute the chunk
that contains it.

## Licence

LGPL-2.1-or-later (`LICENSE`, `NOTICE`).
