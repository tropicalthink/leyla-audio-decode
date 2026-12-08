// Reads the file, decodes the chosen DTS or TrueHD track and writes PCM
// into the AudioWorklet's ring buffer, about a second ahead of what plays.
// Nothing leaves the page: the File is read in place, a range at a time.

import { BlobSource, EncodedPacketSink, Input, MATROSKA, MP4, QTFF, WEBM } from 'mediabunny'
import { createDecoder } from '../index.js'
import { layoutName, planOutput } from './mix.js'

const CHUNK = 4096 // frames per message to the worklet
const DECODES = new Set(['dts', 'truehd'])

let input = null
let audioTracks = []
let feed = null // MessagePort to the worklet
let session = null

const post = (message, transfer) => self.postMessage(message, transfer ?? [])

self.onmessage = (event) => {
  const message = event.data
  const job = {
    open: () => open(message.file),
    probe: () => probe(message.track),
    feed: () => {
      feed = message.port
      feed.onmessage = (e) => {
        if (session && e.data.gen === session.gen) {
          session.read = e.data.read
          session.wake?.()
        }
      }
    },
    play: () => play(message),
    stop: () => stop(),
  }[message.type]
  Promise.resolve()
    .then(job)
    .catch((error) => post({ type: 'error', gen: message.gen, message: error instanceof Error ? error.message : String(error) }))
}

async function open(file) {
  stop()
  input?.dispose()
  input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, MATROSKA, WEBM] })
  const format = await input.getFormat()
  audioTracks = await input.getAudioTracks()
  const video = await input.getPrimaryVideoTrack()
  const duration = await input.computeDuration()
  post({
    type: 'opened',
    container: format.name,
    duration,
    video: video ? { codec: video.codec, width: video.displayWidth, height: video.displayHeight } : null,
    tracks: audioTracks.map((t, index) => ({
      index,
      codec: t.codec,
      channels: t.numberOfChannels,
      sampleRate: t.sampleRate,
      language: t.languageCode,
      name: t.name,
      decodes: DECODES.has(t.codec),
    })),
  })
}

/** Decodes the start of a track to learn what it is: the format the decoder
 * reports, its layout and rate. */
async function probe(index) {
  const track = audioTracks[index]
  const decoder = await createDecoder(track.codec)
  try {
    const sink = new EncodedPacketSink(track)
    let seen = 0
    for await (const packet of sink.packets()) {
      let out
      try {
        out = decoder.decode(packet.data)
      } catch {
        continue
      }
      if (out.channels.length) {
        post({
          type: 'probed', track: index, format: out.format, lossless: out.lossless,
          layout: out.layout, layoutName: layoutName(out.layout), sampleRate: out.sampleRate, bits: out.bits,
        })
        return
      }
      if (++seen > 2000) break
    }
    throw new Error('No audio decoded from the start of this track.')
  } finally {
    decoder.free()
  }
}

function stop() {
  if (session) session.wake?.()
  session = null
}

async function play({ gen, track: index, time, maxChannels, ahead, startAt }) {
  stop()
  const s = { gen, read: 0, wake: null }
  session = s
  const track = audioTracks[index]
  const sink = new EncodedPacketSink(track)
  const first = (await sink.getPacket(time)) ?? (await sink.getFirstPacket())
  if (!first) throw new Error('This track has no packets.')
  const decoder = await createDecoder(track.codec)
  let mixer = null
  let rate = 0
  let written = 0
  let chunk = []
  let chunkFrames = 0
  let chunkStart = 0
  let started = false
  let lastFrames = 0
  let busy = 0
  let decodedSeconds = 0
  let reportedAt = 0

  const flush = () => {
    if (!chunkFrames) return
    const channels = chunk[0].map((_, c) => {
      const joined = new Float32Array(chunkFrames)
      let at = 0
      for (const part of chunk) {
        joined.set(part[c], at)
        at += part[c].length
      }
      return joined
    })
    feed.postMessage({ type: 'pcm', gen, startAt, startFrame: chunkStart, channels }, channels.map((c) => c.buffer))
    written += chunkFrames
    chunkStart += chunkFrames
    chunk = []
    chunkFrames = 0
  }

  try {
    for await (const packet of sink.packets(first)) {
      while (session === s && written - s.read >= ahead) await new Promise((resolve) => (s.wake = resolve))
      if (session !== s) return
      const begun = performance.now()
      let out = null
      try {
        out = decoder.decode(packet.data)
      } catch {
        // A frame the decoder rejects becomes silence of a frame's length,
        // so the sound keeps its place against the picture.
      }
      let pcm
      if (out && out.channels.length) {
        if (!mixer) {
          mixer = planOutput(out.layout, maxChannels)
          rate = out.sampleRate
          post({ type: 'output', gen, labels: mixer.labels, layoutName: layoutName(mixer.labels), passthrough: mixer.passthrough })
        }
        pcm = mixer.mix(out.channels)
        lastFrames = pcm[0].length
        decodedSeconds += lastFrames / rate
      } else if (!out && started && lastFrames) {
        pcm = mixer.labels.map(() => new Float32Array(lastFrames))
      } else {
        continue // TrueHD before its first major sync
      }
      busy += performance.now() - begun
      if (!started) {
        // Start exactly at the asked time: drop what this frame holds before it.
        let startFrame = Math.round(packet.timestamp * rate)
        const skip = Math.min(pcm[0].length, Math.max(0, Math.round(time * rate) - startFrame))
        if (skip === pcm[0].length) continue
        pcm = pcm.map((c) => c.subarray(skip))
        startFrame += skip
        chunkStart = startFrame
        started = true
      }
      chunk.push(pcm)
      chunkFrames += pcm[0].length
      if (chunkFrames >= CHUNK) flush()
      if (decodedSeconds - reportedAt >= 2) {
        post({ type: 'cost', gen, percentOfCore: (busy / 10) / decodedSeconds })
        reportedAt = decodedSeconds
      }
    }
    if (session !== s) return
    flush()
    feed.postMessage({ type: 'end', gen, startAt })
  } finally {
    decoder.free()
  }
}
