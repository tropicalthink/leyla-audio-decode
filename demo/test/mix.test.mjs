import assert from 'node:assert/strict'
import { test } from 'node:test'
import { layoutName, planOutput } from '../mix.js'

const L71 = ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR']
const ones = (n) => Array.from({ length: n }, () => Float32Array.of(1))

test('channels the output has pass through untouched', () => {
  const plan = planOutput(L71, 8)
  assert.equal(plan.passthrough, true)
  const input = ones(8)
  assert.equal(plan.mix(input), input)
})

test('7.1 to stereo: ITU levels, LFE out, scaled so a full-scale mix cannot clip', () => {
  const plan = planOutput(L71, 2)
  assert.deepEqual(plan.labels, ['FL', 'FR'])
  const [left, right] = plan.mix(ones(8))
  // FL + 0.707 (FC + BL + SL), normalised to 1.
  assert.ok(Math.abs(left[0] - 1) < 1e-6 && Math.abs(right[0] - 1) < 1e-6)
  const lfeOnly = ones(8).map((c, i) => (i === 3 ? c : new Float32Array(1)))
  assert.equal(plan.mix(lfeOnly)[0][0], 0)
})

test('7.1 to a 5.1 output folds the back pair into the sides', () => {
  const plan = planOutput(L71, 6)
  assert.deepEqual(plan.labels, ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'])
  const backLeftOnly = ones(8).map((c, i) => (i === 4 ? c : new Float32Array(1)))
  const out = plan.mix(backLeftOnly)
  assert.ok(out[4][0] > 0.4 && out[4][0] < 0.42, 'BL into SL at -3 dB, scaled: ' + out[4][0])
  assert.equal(out[5][0], 0)
})

test('layout names', () => {
  assert.equal(layoutName(L71), '7.1')
  assert.equal(layoutName(['FL', 'FR', 'FC', 'LFE', 'SL', 'SR']), '5.1')
  assert.equal(layoutName(['FL', 'FR']), 'stereo')
  assert.equal(layoutName(['FL', 'FR', 'FC', 'LFE', 'BC', 'SL', 'SR']), '6.1')
  assert.equal(layoutName(['FL', 'FR', 'FC', 'LFE', 'TFL', 'TFR', 'SL', 'SR']), '8 channels')
})
