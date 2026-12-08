// Fits decoded channels to the output the device has. Channels the output
// has pass through; with fewer speakers, 7.1 folds to 5.1 and anything
// else to stereo, at ITU-R BS.775 levels (centre and surrounds at -3 dB,
// LFE left out, heights and wides into the nearest bed channel), then
// scaled so no output can sum past full scale. The same matrix Leyla's web
// player uses. A matrix has no state, so frames joined after it stay joined.

const H = Math.SQRT1_2
const STEREO = {
  FL: [1, 0], FR: [0, 1], FC: [H, H], LFE: [0, 0],
  SL: [H, 0], SR: [0, H], BL: [H, 0], BR: [0, H], BC: [H * H, H * H],
}
const TO_BED = {
  FLC: ['FL', H], WL: ['FL', H], TFL: ['FL', H],
  FRC: ['FR', H], WR: ['FR', H], TFR: ['FR', H],
  TC: ['FC', H], TFC: ['FC', H],
  SDL: ['SL', H], TSL: ['SL', H], SDR: ['SR', H], TSR: ['SR', H],
  TBL: ['BL', H], TBR: ['BR', H], TBC: ['BC', H], LFE2: ['LFE', 1],
}
const LAYOUT_51 = ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR']
const BY_COUNT = {
  1: ['FC'], 2: ['FL', 'FR'], 3: ['FL', 'FR', 'FC'], 4: ['FL', 'FR', 'SL', 'SR'], 5: ['FL', 'FR', 'FC', 'SL', 'SR'],
  6: LAYOUT_51, 7: ['FL', 'FR', 'FC', 'LFE', 'BC', 'SL', 'SR'], 8: ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR'],
}

/** A name for a layout: '5.1', '7.1', 'stereo', or the channel count. */
export function layoutName(labels) {
  const has = (...names) => names.every((n) => labels.includes(n))
  const lfe = labels.includes('LFE') ? 1 : 0
  if (labels.length === 1) return 'mono'
  if (labels.length === 2 && has('FL', 'FR')) return 'stereo'
  if (has('FL', 'FR', 'FC', 'SL', 'SR', 'BL', 'BR') && labels.length === 7 + lfe) return '7.' + lfe
  if (has('FL', 'FR', 'FC', 'BC', 'SL', 'SR') && labels.length === 6 + lfe) return '6.' + lfe
  if (has('FL', 'FR', 'FC') && (has('SL', 'SR') || has('BL', 'BR')) && labels.length === 5 + lfe) return '5.' + lfe
  return labels.length + ' channels'
}

function bedOf(label) {
  if (label in STEREO) return [[label, 1]]
  return TO_BED[label] ? [TO_BED[label]] : []
}

/**
 * Plans the output for a decoded layout and a device's channel count.
 * @param {(string|null)[]} layout the decoder's labels
 * @param {number} maxChannels `AudioContext.destination.maxChannelCount`
 * @returns {{ labels: string[], passthrough: boolean, mix(channels: Float32Array[]): Float32Array[] }}
 */
export function planOutput(layout, maxChannels) {
  const labels = layout.every(Boolean) ? layout : BY_COUNT[layout.length] ?? BY_COUNT[2].slice(0, layout.length)
  const known = labels.every((l) => l in STEREO || l in TO_BED)
  if (labels.length <= maxChannels && (known || labels.length <= 2)) {
    return { labels, passthrough: true, mix: (channels) => channels }
  }
  const out = maxChannels >= 6 && labels.length > 6 ? LAYOUT_51 : maxChannels >= 2 ? ['FL', 'FR'] : ['FC']
  // gains[o][i]: decoded channel i into output channel o.
  const gains = out.map(() => new Float64Array(labels.length))
  const source = new Set(labels)
  labels.forEach((label, i) => {
    for (const [bed, g] of bedOf(label)) {
      if (out.length === 6) {
        // 7.1 to 5.1: a channel 5.1 has stays; the back pair joins the sides at -3 dB.
        const direct = out.indexOf(bed)
        if (direct !== -1) gains[direct][i] += g
        else if (bed === 'BL') gains[4][i] += g * (source.has('SL') ? H : 1)
        else if (bed === 'BR') gains[5][i] += g * (source.has('SR') ? H : 1)
        else if (bed === 'BC') { gains[4][i] += g * H; gains[5][i] += g * H }
      } else {
        const [l, r] = STEREO[bed]
        if (out.length === 1) gains[0][i] += (g * (l + r)) / 2
        else { gains[0][i] += g * l; gains[1][i] += g * r }
      }
    }
  })
  const loudest = Math.max(1, ...gains.map((row) => row.reduce((a, b) => a + b, 0)))
  for (const row of gains) for (let i = 0; i < row.length; i++) row[i] /= loudest
  return {
    labels: out,
    passthrough: false,
    mix(channels) {
      const n = channels[0].length
      return gains.map((row) => {
        const target = new Float32Array(n)
        row.forEach((g, i) => {
          if (!g) return
          const from = channels[i]
          for (let k = 0; k < n; k++) target[k] += from[k] * g
        })
        return target
      })
    },
  }
}
