// Plays the demo in headless Chromium on DTS and TrueHD films, in MKV and
// MP4 (test/make-media.sh), and checks that:
// - the decoder reports the right format and layout, and the page says so;
// - what the AudioWorklet played is exactly the package's own decode of the
//   same frames, mixed for this output: no sample lost, doubled or changed
//   at any frame, chunk or render-quantum join;
// - the muted video follows the sound's clock, before and after a seek.
//
// Runs in Chromium (CHROMIUM=/path/to/chrome) or, with BROWSER=firefox, in
// Firefox (FIREFOX=/path/to/firefox). Needs ffmpeg with libx264.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createDecoder } from '../../index.js'
import { dtsFrames, periodJump, truehdUnits } from '../../test/streams.mjs'
import { planOutput } from '../mix.js'
import { launch as chromium } from './browser.mjs'
import { launch as firefox } from './firefox.mjs'

const here = new URL('.', import.meta.url).pathname
const demo = join(here, '..')
const media = join(here, 'output')
const RECORD = 1.5 // seconds the worklet records from the start

let server
let base
let browser

before(async () => {
  execFileSync(join(here, 'make-media.sh'), { stdio: 'ignore' })
  execFileSync('node', [join(demo, 'build.mjs')], { stdio: 'ignore' })
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json' }
  server = createServer((req, res) => {
    const path = join(demo, 'dist', new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html'))
    if (!path.startsWith(join(demo, 'dist')) || !existsSync(path)) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + server.address().port
  browser = await (process.env.BROWSER === 'firefox' ? firefox() : chromium())
})

after(async () => {
  await browser?.close()
  server?.close()
})

/** The package's decode of the fixture, mixed as the demo mixes it. */
async function expected(codec, maxChannels) {
  const raw = readFileSync(new URL('../../test/fixtures/tone-5.1.' + (codec === 'dts' ? 'dts' : 'thd'), import.meta.url))
  const frames = codec === 'dts' ? dtsFrames(raw) : truehdUnits(raw)
  const decoder = await createDecoder(codec)
  let mixer = null
  const parts = []
  for (const frame of frames) {
    const out = decoder.decode(frame)
    if (!out.channels.length) continue
    mixer ??= planOutput(out.layout, maxChannels)
    parts.push(mixer.mix(out.channels))
  }
  decoder.free()
  return mixer.labels.map((_, c) => Float32Array.from(parts.flatMap((p) => Array.from(p[c]))))
}

const state = (page) => page.evaluate(`({
  probe: demo.probe, output: demo.output, maxChannels: demo.maxChannels, videoUsable: demo.videoUsable,
  underruns: demo.underruns, error: demo.error, clock: demo.clock, drift: demo.drift, worstDrift: demo.worstDrift,
  settleMs: demo.settleMs, driftLog: demo.driftLog.slice(-60),
  video: document.getElementById('video').currentTime, rate: demo.ctx && demo.ctx.sampleRate,
  facts: [...document.querySelectorAll('.facts dd')].map((d) => d.textContent),
})`)

for (const [name, codec, format, lossless] of [
  ['dts.mkv', 'dts', 'DTS', false],
  ['dts.mp4', 'dts', 'DTS', false],
  ['truehd.mkv', 'truehd', 'Dolby TrueHD', true],
  ['truehd.mp4', 'truehd', 'Dolby TrueHD', true],
]) {
  test(name + ': decodes, plays gaplessly and holds the picture in sync', { timeout: 60000 }, async () => {
    const page = await browser.page(base + '/?record=' + RECORD)
    try {
      await page.setFile('#file', join(media, name))
      await page.waitFor('demo.recorded !== null || demo.error', 20000)
      let s = await state(page)
      assert.equal(s.error, null)
      assert.equal(s.probe.format, format)
      assert.equal(s.probe.lossless, lossless)
      assert.deepEqual(s.probe.layout, ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'])
      assert.equal(s.rate, 48000)
      assert.match(s.facts[0], new RegExp('^' + format))
      assert.match(s.facts[1], /^5\.1 · 48 kHz/)
      assert.match(s.facts[2], lossless ? /^Yes/ : /^No/)

      // Exactly the package's samples, from the first frame on.
      const played = []
      for (let c = 0; c < (await page.evaluate('demo.recorded.length')); c++) {
        played.push(JSON.parse(await page.evaluate('JSON.stringify(Array.from(demo.recorded[' + c + ']))')))
      }
      const want = await expected(codec, s.maxChannels)
      assert.equal(played.length, want.length)
      for (let c = 0; c < played.length; c++) {
        const n = played[c].length
        let firstDiff = -1
        for (let i = 0; i < n; i++) {
          if (played[c][i] !== want[c][i]) {
            firstDiff = i
            break
          }
        }
        assert.equal(firstDiff, -1, 'channel ' + c + ' differs from sample ' + firstDiff)
      }
      const jump = periodJump(Float32Array.from(played[0]), 48, 4800)
      assert.ok(jump < 0.004, 'largest jump against the previous period: ' + jump)

      // The picture follows the sound.
      if (s.videoUsable) {
        await page.waitFor('demo.clock && demo.clock.frame > 3.5 * 48000', 10000)
        s = await state(page)
        assert.ok(s.settleMs !== null && s.settleMs < 1500, 'video in step after ' + s.settleMs + ' ms')
        assert.ok(s.worstDrift < 0.04, 'worst picture-to-sound drift once in step ' + s.worstDrift + ', recent [ms, ms]: ' + JSON.stringify(s.driftLog))
        assert.ok(Math.abs(s.drift) < 0.03, 'drift now ' + s.drift)
      }

      // A seek starts the sound exactly where asked, and the picture follows.
      await page.evaluate("(() => { const seek = document.getElementById('seek'); seek.value = '5'; seek.dispatchEvent(new Event('change')) })()")
      await page.waitFor("demo.clock && demo.clock.state === 'playing' && demo.clock.frame >= 5 * 48000", 10000)
      const startFrame = await page.evaluate('demo.clock.frame')
      assert.ok(startFrame - 5 * 48000 < 48000 * 0.2, 'sound restarted at frame ' + startFrame)
      if (s.videoUsable) {
        await page.waitFor('demo.clock.frame > 6 * 48000', 10000)
        s = await state(page)
        assert.ok(s.settleMs !== null && s.settleMs < 1500, 'video in step ' + s.settleMs + ' ms after the seek')
        assert.ok(s.worstDrift < 0.04, 'worst drift after the seek ' + s.worstDrift)
        assert.ok(Math.abs(s.drift) < 0.03, 'drift after the seek ' + s.drift)
        assert.ok(s.video > 5.5, 'video at ' + s.video)
      }
      s = await state(page)
      assert.equal(s.underruns, 0, 'the ring never ran dry')
      assert.deepEqual(page.errors, [])
      console.log(name, 'video', s.videoUsable ? 'played' : 'not playable here', 'settled in', Math.round(s.settleMs), 'ms, worst drift', s.worstDrift.toFixed(3), 'output', s.output.layoutName)
    } finally {
      await page.close()
    }
  })
}
