// Decodes short DTS and TrueHD clips made by ffmpeg (test/fixtures/, see
// test/make-fixtures.sh): a 1 kHz tone at 48 kHz in 5.1, every channel the
// same tone. Checks the sample rate, the layout, what the decoder says it
// decoded, and that the frames join without a gap: the tone repeats every
// 48 samples exactly, so one sample lost or doubled anywhere shows up as a
// jump between a sample and the one a period before it.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDecoder, setLogHandler } from '../index.js'
import { dtsFrames, truehdUnits, periodJump } from './streams.mjs'

const fixture = (name) => readFileSync(new URL('./fixtures/' + name, import.meta.url))
const LAYOUT_51 = ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR']

function decodeAll(decoder, frames) {
  const sizes = []
  const left = []
  let last
  for (const frame of frames) {
    const out = decoder.decode(frame)
    sizes.push(out.channels.length ? out.channels[0].length : 0)
    if (out.channels.length) {
      last = out
      left.push(out.channels[0])
    }
  }
  const all = new Float32Array(left.reduce((n, a) => n + a.length, 0))
  let at = 0
  for (const a of left) {
    all.set(a, at)
    at += a.length
  }
  return { last, sizes, all }
}

test('DTS: 5.1 core, a gapless 1 kHz tone', async () => {
  const frames = dtsFrames(fixture('tone-5.1.dts'))
  const decoder = await createDecoder('dts')
  const { last, sizes, all } = decodeAll(decoder, frames)
  decoder.free()
  assert.equal(last.sampleRate, 48000)
  assert.deepEqual(last.layout, LAYOUT_51)
  assert.equal(last.format, 'DTS')
  assert.equal(last.lossless, false)
  assert.ok(sizes.every((n) => n === 512), 'every DTS frame is 512 samples')
  assert.equal(all.length, frames.length * 512)
  // DTS is lossy: allow its noise, far below the 0.016 a one-sample slip gives.
  const jump = periodJump(all, 48, 4800)
  assert.ok(jump < 0.004, 'largest jump against the previous period: ' + jump)
})

test('DTS: coreOnly gives the same samples from a core-only stream', async () => {
  const frames = dtsFrames(fixture('tone-5.1.dts'))
  const full = await createDecoder('dts')
  const core = await createDecoder('dts', { coreOnly: true })
  const a = decodeAll(full, frames).all
  const b = decodeAll(core, frames).all
  full.free()
  core.free()
  assert.deepEqual(a, b)
})

test('TrueHD: 5.1, lossless, a gapless 1 kHz tone', async () => {
  const units = truehdUnits(fixture('tone-5.1.thd'))
  const decoder = await createDecoder('truehd')
  const { last, sizes, all } = decodeAll(decoder, units)
  decoder.free()
  assert.equal(last.sampleRate, 48000)
  assert.deepEqual(last.layout, LAYOUT_51)
  assert.equal(last.format, 'Dolby TrueHD')
  assert.equal(last.lossless, true)
  assert.ok(sizes.every((n) => n === 40), 'every access unit is 40 samples at 48 kHz')
  assert.equal(all.length, 96000)
  const jump = periodJump(all, 48, 4800)
  assert.ok(jump < 1e-3, 'largest jump against the previous period: ' + jump)
})

test('TrueHD: a decoder started mid-stream waits for a major sync, then plays', async () => {
  const units = truehdUnits(fixture('tone-5.1.thd'))
  const decoder = await createDecoder('truehd')
  const { sizes } = decodeAll(decoder, units.slice(1001))
  decoder.free()
  const first = sizes.findIndex((n) => n > 0)
  assert.ok(first > 0 && first <= 128, 'first audio after ' + first + ' access units')
  assert.ok(sizes.slice(first).every((n) => n === 40))
})

test('a frame the decoder rejects throws, and the decoder goes on; its log line reaches the handler', async () => {
  const lines = []
  setLogHandler((line) => lines.push(line))
  const frames = dtsFrames(fixture('tone-5.1.dts'))
  const decoder = await createDecoder('dts')
  const broken = frames[3].slice()
  broken.fill(0x55, 4)
  assert.throws(() => decoder.decode(broken))
  assert.equal(decoder.decode(frames[4]).channels[0].length, 512)
  decoder.free()
  setLogHandler(null)
  assert.ok(lines.some((line) => line.includes('dca')), 'log: ' + lines.join(' | '))
})

test('free twice is safe; decode after free throws; an unknown codec rejects', async () => {
  const decoder = await createDecoder('truehd')
  decoder.free()
  decoder.free()
  assert.throws(() => decoder.decode(new Uint8Array(8)), /freed/)
  await assert.rejects(createDecoder('aac'), /unknown codec/)
})
