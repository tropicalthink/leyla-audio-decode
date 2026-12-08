# The demo

A static page that plays the DTS, DTS-HD MA or TrueHD track of an MKV or
MP4 file in the browser, with the file's video beside it, and nothing
uploaded: <https://tropicalthink.github.io/leyla-audio-decode/>.

- `worker.js` reads the file with [Mediabunny](https://mediabunny.dev)
  (the demo's only dependency; the package itself has none), decodes the
  track with `createDecoder`, mixes it to the output's channels (`mix.js`)
  and writes the PCM about a second ahead into
- `worklet.js`, an AudioWorklet that plays from a ring buffer, 128 frames
  at a time, so separately decoded frames come out as one signal. The
  Worker writes to it through a MessagePort of its own; no
  SharedArrayBuffer, so no cross-origin isolation headers are needed.
- `main.js` plays the video muted from the same file and keeps it on the
  sound's clock (`getOutputTimestamp`), by nudging its rate.

```sh
npm install
npm run samples   # the two test films (needs ffmpeg)
npm start         # http://localhost:8000
npm test          # headless Chromium: decodes, plays, layout, gapless, sync
```

`npm run build` writes the site to `dist/`; `.github/workflows/pages.yml`
publishes it.
