// A small wrapper over the Emscripten module: one decoder per stream,
// one MP4 sample (or one raw DTS frame / TrueHD access unit) in, planar
// float PCM and the channel layout out. Works in browsers, Workers and Node.
import createLeylaAudio from './dist/leyla-audio-decode.js'

const CODECS = { dts: 0, truehd: 1 }

// FFmpeg's AVChannel numbers, the ones a DTS or TrueHD stream can use.
const CHANNEL_NAMES = [
  'FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'FLC', 'FRC', 'BC', 'SL', 'SR',
  'TC', 'TFL', 'TFC', 'TFR', 'TBL', 'TBC', 'TBR',
]
const EXTRA_NAMES = { 29: 'DL', 30: 'DR', 31: 'WL', 32: 'WR', 33: 'SDL', 34: 'SDR', 35: 'LFE2', 36: 'TSL', 37: 'TSR', 38: 'BFC', 39: 'BFL', 40: 'BFR' }

function channelName(id) {
  if (id < 0) return null
  return CHANNEL_NAMES[id] ?? EXTRA_NAMES[id] ?? null
}

let modulePromise = null
function loadModule() {
  if (!modulePromise) {
    modulePromise = createLeylaAudio().catch((error) => {
      modulePromise = null
      throw error
    })
  }
  return modulePromise
}

/**
 * Create a decoder for one stream.
 * @param {'dts' | 'truehd'} codec
 * @param {{ coreOnly?: boolean }} [options] coreOnly: DTS only, decode the
 *   lossy core and skip a DTS-HD MA lossless extension.
 */
export async function createDecoder(codec, options = {}) {
  if (!(codec in CODECS)) throw new Error(`unknown codec ${codec}; use 'dts' or 'truehd'`)
  const m = await loadModule()
  let handle = m._leyla_audio_create(CODECS[codec], options.coreOnly ? 1 : 0)
  if (!handle) throw new Error(`${codec} decoder could not be created`)
  let input = 0
  let capacity = 0
  return {
    /**
     * Decode one frame. A TrueHD decoder keeps state between access units
     * and starts producing audio at the first major sync; after a seek,
     * free this decoder and create a new one.
     * @param {Uint8Array} data
     * @returns {{ channels: Float32Array[], sampleRate: number, layout: (string|null)[], bits: number }}
     */
    decode(data) {
      if (!handle) throw new Error('decoder already freed')
      if (data.byteLength > capacity) {
        if (input) m._free(input)
        capacity = data.byteLength
        input = m._malloc(capacity)
        if (!input) throw new Error('out of WASM memory')
      }
      m.HEAPU8.set(data, input)
      const samples = m._leyla_audio_decode(handle, input, data.byteLength)
      if (samples < 0) throw new Error(`decode error ${samples}`)
      const sampleRate = m._leyla_audio_sample_rate(handle)
      const bits = m._leyla_audio_bits(handle)
      if (samples === 0) return { channels: [], sampleRate, layout: [], bits }
      const count = m._leyla_audio_channels(handle)
      const stride = m._leyla_audio_stride(handle)
      // Read the heap only after decoding: a memory growth replaces it.
      const base = m._leyla_audio_output(handle) >> 2
      const heap = m.HEAPF32
      const channels = []
      const layout = []
      for (let c = 0; c < count; c++) {
        channels.push(heap.slice(base + c * stride, base + c * stride + samples))
        layout.push(channelName(m._leyla_audio_channel(handle, c)))
      }
      return { channels, sampleRate, layout, bits }
    },
    /** Release the decoder's memory. */
    free() {
      if (!handle) return
      m._leyla_audio_destroy(handle)
      handle = 0
      if (input) m._free(input)
      input = 0
      capacity = 0
    },
  }
}
