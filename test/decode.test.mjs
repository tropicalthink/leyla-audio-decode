// Decodes short DTS and TrueHD clips made by ffmpeg (test/fixtures/, see
// test/make-fixtures.sh) and checks the sample rate, the channel layout and
// that a 1 kHz tone comes out as a 1 kHz tone.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createDecoder } from '../index.js'

const here = new URL('./fixtures/', import.meta.url)

function dtsFrames(buf) {
  const starts = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === 0x7f && buf[i + 1] === 0xfe && buf[i + 2] === 0x80 && buf[i + 3] === 0x01) starts.push(i)
  }
  return starts.map((s, k) => buf.subarray(s, starts[k + 1] ?? buf.length))
}

function truehdUnits(buf) {
  const units = []
  for (let i = 0; i + 2 <= buf.length; ) {
    const len = (((buf[i] & 0x0f) << 8) | buf[i + 1]) * 2
    if (len === 0) break
    units.push(buf.subarray(i, i + len))
    i += len
  }
  return units
}

function zeroCrossingHz(samples, rate) {
  let n = 0
  for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 && samples[i] >= 0) n++
  return (n * rate) / samples.length
}

async function check(codec, file, split, expect) {
  const frames = split(readFileSync(new URL(file, here)))
  const decoder = await createDecoder(codec)
  const left = []
  let last
  for (const frame of frames) {
    const out = decoder.decode(frame)
    if (out.channels.length) {
      last = out
      left.push(out.channels[0])
    }
  }
  decoder.free()
  assert.ok(last, codec + ': no audio decoded')
  assert.equal(last.sampleRate, 48000)
  assert.deepEqual(last.layout, expect)
  const all = Float32Array.from(left.flatMap((a) => Array.from(a)))
  const hz = zeroCrossingHz(all.subarray(4800), 48000)
  assert.ok(Math.abs(hz - 1000) < 10, codec + ': tone came out at ' + hz.toFixed(1) + ' Hz')
  console.log('ok', codec, frames.length, 'frames,', all.length, 'samples,', last.layout.join(' '), hz.toFixed(1), 'Hz')
}

await check('dts', 'tone-5.1.dts', dtsFrames, ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'])
await check('truehd', 'tone-5.1.thd', truehdUnits, ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'])
