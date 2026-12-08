# leyla-audio-decode

Decode DTS, DTS-HD Master Audio and Dolby TrueHD in the browser, in a
Worker or in Node. Browsers can't play these formats; with this module a
web page can play the original soundtrack of a Blu-ray rip without a
server converting it.

It is FFmpeg's own `dca` and `truehd` decoders compiled to WebAssembly,
one ES module with the WASM inlined, LGPL-2.1-or-later. It is a building
block: you give it frames from your demuxer, it gives you float PCM, the
channel layout and what it decoded. Reading the file, mixing for the
speakers and playing in time are yours; the demo shows one way to do all
three. Built for [Leyla](https://leyla.media), usable by anyone.

**Demo: <https://tropicalthink.github.io/leyla-audio-decode/>.** Drop an
MKV or MP4 with a DTS, DTS-HD MA or TrueHD track and hear it, with its
picture, in the page. Nothing is uploaded.

## What it decodes

| Stream | What comes out |
|---|---|
| DTS (core, ES, 96/24), DTS-HD High Resolution | The decoded signal, as FFmpeg decodes it |
| DTS-HD Master Audio | The lossless layer, bit-exact (`lossless: true`); `coreOnly` plays the lossy core instead |
| Dolby TrueHD | Bit-exact, up to 7.1 |
| TrueHD with Atmos | The 7.1 presentation every Atmos stream carries. Objects and heights are not decoded: there is no Atmos renderer here |
| DTS:X | Its DTS-HD MA base, as FFmpeg decodes it; not yet checked on a real DTS:X file |

Each decode says what it decoded: `format` (`'DTS-HD Master Audio'`,
`'Dolby TrueHD + Atmos'`, ...) and `lossless`, from the decoder's own
profile, so a DTS-HD MA stream whose lossless layer failed to decode and
fell back to the core reports `lossless: false`.

## What it costs

Size: 954,738 bytes, 422,028 gzipped; compiled once per page or Worker.

CPU, measured on 2026-12-08 on 20-second clips from Blu-ray rips, as a
share of one core of an AMD Ryzen 5 2600 (a 2018 desktop CPU), decoding
only (Node 24):

| Track | One core |
|---|---|
| DTS-HD MA 7.1, 48 kHz 24-bit, lossless layer | 3.2% |
| The same, `coreOnly` (its 5.1 core) | 0.9% |
| TrueHD Atmos 7.1, 48 kHz 24-bit | 2.3% |
| TrueHD 5.1, 96 kHz 24-bit | 2.5% |

In the demo, in Chromium, decoding plus the mix to stereo took 5 to 6% of
one core for the same files. A phone needs several times as much; the
demo shows the figure live on whatever device opens it.

## Install

```sh
npm install github:tropicalthink/leyla-audio-decode#v1.0.0
```

Or with no build step, straight from a CDN:

```js
import { createDecoder } from 'https://cdn.jsdelivr.net/gh/tropicalthink/leyla-audio-decode@v1.0.0/index.js'
```

## Use

One decoder per stream. Give it one frame at a time: a sample from an MP4
(`dtsc`, `dtsh`, `dtsl`, `mlpa`, or DTS as `mp4a`) or a Matroska
block (`A_DTS`, `A_TRUEHD`), or one frame of a raw `.dts` / `.thd`
stream.

```js
import { createDecoder } from 'leyla-audio-decode'

const decoder = await createDecoder('truehd') // or 'dts'
for (const frame of frames) {
  const { channels, sampleRate, layout, format, lossless } = decoder.decode(frame)
  // channels: Float32Array[], one per channel; layout: ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR']
}
decoder.free()
```

- A TrueHD decoder keeps state between access units and starts producing
  audio at the next major sync (within 128 units, about 0.1 s): until then
  `channels` is empty. After a seek, `free()` it and create a new one.
- A frame the decoder rejects throws; the decoder carries on with the next.
  To keep the sound in place against a picture, put silence of a frame's
  length where it was.
- The channels are in FFmpeg's order (WAVE order). For 5.1 that is also Web
  Audio's order, so a 6-channel node mixes itself to stereo; 7.1 needs a
  mix of your own (`demo/mix.js` has one).
- `setLogHandler(fn)` receives FFmpeg's log lines; by default they are
  dropped.
- `./raw` exports the Emscripten module itself
  (`dist/leyla-audio-decode.d.ts` has its functions) if you want to manage
  the WASM memory yourself.

Bundlers: the module carries a Node-only `import("module")` that never
runs in a page; the package's `browser` field tells bundlers that respect
it (esbuild, webpack, Vite) to leave it out.

## Playing it without gaps

Decoded frames are short (DTS 512 samples, TrueHD 40), so scheduling one
`AudioBufferSourceNode` per frame clicks at every join and drifts.
Decode in a Worker and play from a ring buffer in an AudioWorklet, which
asks for 128 frames at a time and gets them, whichever decoded frames they
came from. The Worker writes to the worklet through a `MessagePort` of
its own, so no `SharedArrayBuffer` and no cross-origin isolation headers.

`ring.js`, the worklet:

```js
class Ring extends AudioWorkletProcessor {
  constructor({ processorOptions: { channels, seconds } }) {
    super()
    this.size = Math.ceil(seconds * sampleRate)
    this.ring = Array.from({ length: channels }, () => new Float32Array(this.size))
    this.read = 0
    this.write = 0
    this.port.onmessage = ({ data: feed }) => {
      this.feed = feed // the Worker's end of the pipe
      feed.onmessage = ({ data: planes }) => {
        for (let c = 0; c < this.ring.length; c++) {
          for (let i = 0; i < planes[c].length; i++) this.ring[c][(this.write + i) % this.size] = planes[c][i]
        }
        this.write += planes[0].length
      }
    }
  }

  process(_, [out]) {
    const n = out[0].length
    // Not enough yet: this quantum is silence, and nothing is skipped.
    if (this.write - this.read < n) return true
    for (let c = 0; c < out.length; c++) {
      for (let i = 0; i < n; i++) out[c][i] = this.ring[c][(this.read + i) % this.size]
    }
    this.read += n
    if (this.read % (n * 16) === 0) this.feed.postMessage(this.read) // about every 40 ms
    return true
  }
}
registerProcessor('ring', Ring)
```

`decode.js`, the Worker:

```js
import { createDecoder } from 'leyla-audio-decode'

self.onmessage = async ({ data: { codec, frames, port } }) => {
  const decoder = await createDecoder(codec)
  let written = 0
  let played = 0
  let wake = null
  port.onmessage = ({ data }) => {
    played = data
    wake?.()
  }
  for (const frame of frames) { // your demuxer's packets, in order
    // Stay about a second ahead of what plays, well inside the ring.
    while (written - played > 48000) await new Promise((resolve) => (wake = resolve))
    const { channels } = decoder.decode(frame)
    if (!channels.length) continue
    port.postMessage(channels, channels.map((c) => c.buffer))
    written += channels[0].length
  }
  decoder.free()
}
```

The page, for a 5.1 stream at 48 kHz:

```js
const ctx = new AudioContext({ sampleRate: 48000 }) // the stream's own rate
await ctx.audioWorklet.addModule('ring.js')
const node = new AudioWorkletNode(ctx, 'ring', {
  numberOfInputs: 0,
  outputChannelCount: [6],
  processorOptions: { channels: 6, seconds: 3 },
})
node.connect(ctx.destination) // Web Audio mixes 5.1 down for a stereo output
const pipe = new MessageChannel()
node.port.postMessage(pipe.port1, [pipe.port1])
const worker = new Worker(new URL('decode.js', import.meta.url), { type: 'module' })
worker.postMessage({ codec: 'truehd', frames, port: pipe.port2 }, [pipe.port2])
```

## In sync with a picture

Play the video muted from the same file and let the sound be the clock:
the worklet reports which frame it is about to play at which context time,
`AudioContext.getOutputTimestamp()` says when a context time reaches the
speakers, and from the two the page knows the media time being heard at
any moment. The video is steered to it by its `playbackRate` (a muted
video at 0.8x to 1.25x for a moment looks no different) and only jumps
after a stall. With `requestVideoFrameCallback` the comparison is per
frame: each frame's time against the sound heard as it is shown. The demo
does this (`demo/main.js`, `demo/worklet.js`). Its test, in headless
Chromium and Firefox, where the audio clock moves in bursts of tens of
milliseconds, brings the picture into step within about 0.3 s of the
sound starting or a seek, and its worst reading after that was 10 to 25
ms.

The other way, for an MSE player, is to encode the PCM to FLAC or Opus
(WebCodecs' `AudioEncoder`, or a FLAC encoder of your own) and append it
to a `SourceBuffer` beside the video, so the browser keeps them together.
That is what Leyla's own player does.

## Where it fits

- Web players and media servers' web clients: play DTS and TrueHD tracks
  without converting them on the server, so a Raspberry Pi or a NAS can
  serve them.
- Electron and other desktop web apps.
- Tools that look at a file without uploading it: its layout, its format,
  whether it is lossless, its levels.
- Node scripts that need PCM from DTS or TrueHD without an ffmpeg binary.

It is not a player, a demuxer, a resampler or an Atmos renderer, and it
does not encode.

## Browsers

The decoder needs WebAssembly only. The demo uses module Workers,
AudioWorklet and `getOutputTimestamp`, which current Chrome, Firefox and
Safari all have; whether a browser can show the file's picture depends on
its own codec and container support (Safari plays no Matroska), and the
sound plays either way.

## Test

```sh
npm test                    # the decoder: layouts, formats, gapless frame joins
cd demo && npm ci && npm test   # the demo in headless Chromium (needs chromium and ffmpeg)
```

`test/make-fixtures.sh` remakes the DTS and TrueHD fixtures with ffmpeg.
The demo's test plays them in MKV and MP4 and checks that what the
AudioWorklet played is exactly the package's own decode, sample for
sample, that the layout and format shown are right, and that the picture
follows the sound before and after a seek. `BROWSER=firefox npm test`
runs it in Firefox. The README's own ring-buffer example was checked the
same way: what it played was the decode, sample for sample.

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
| sha256 | `40f251b9b709b8348f5ae5ac0fe32003e8d9845f525123d6d79b3b88fae395d6` |
| Size | 954,738 bytes (422,028 gzip -9) |

## Rebuilding and replacing

```sh
./build.sh
```

It prints the new file's sha256 and gzip size. The module in `dist/` is the build this repo ships (and Leyla uses). Rebuilding with the
pinned inputs gives the same bytes (`SOURCE_DATE_EPOCH=0`, path prefixes mapped); checked again on 2026-12-08. To replace the module
in a running deployment, as the LGPL allows, build your own with this script
(or any FFmpeg build exposing `glue.c`'s functions) and substitute the chunk
that contains it.

## Licence

LGPL-2.1-or-later (`LICENSE`, `NOTICE`).
