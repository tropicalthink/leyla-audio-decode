// The page: opens a file in the decoding Worker, plays the sound through
// the ring-buffer AudioWorklet, and keeps the muted video on the sound's
// clock.

import { planOutput } from './mix.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
if (params.get('theme') === 'light' || params.get('theme') === 'dark') document.documentElement.dataset.theme = params.get('theme')

const AHEAD = 1.0 // seconds decoded ahead of what plays
const RING = 3.0 // seconds the ring holds
const START = 0.25 // seconds buffered before sound starts
const SYNC_SEEK = 0.5 // drift past which the video jumps instead of catching up
const IN_STEP = 0.02 // drift counted as in step

const ui = {
  drop: $('drop'), file: $('file'), status: $('status'), player: $('player'), screen: $('screen'),
  video: $('video'), note: $('screen-note'), play: $('play'), seek: $('seek'), time: $('time'),
  duration: $('duration'), trackPicker: $('track-picker'), track: $('track'),
  format: $('fact-format'), channels: $('fact-channels'), lossless: $('fact-lossless'),
  output: $('fact-output'), cost: $('fact-cost'), sync: $('fact-sync'),
}

// Everything the page knows, also read by the headless test (window.demo).
const state = {
  opened: null, probe: null, output: null, ctx: null, node: null, gen: 0, playing: false, ended: false,
  clock: null, videoUsable: false, scrubbing: false, drift: null, worstDrift: 0, underruns: 0,
  // Since the last start or seek: when the sound began, how long the video
  // took to come into step, and its worst drift after that.
  soundAt: null, firstFrame: 0, settleMs: null,
  // The last two hundred drift readings, [ms since the sound began, drift].
  driftLog: [],
  recorded: null, error: null, cost: null, url: null,
}
window.demo = state

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
worker.onmessage = (event) => onWorker(event.data)

function setStatus(text, error = false) {
  ui.status.textContent = text
  ui.status.classList.toggle('error', error)
  if (error) state.error = text
}

function clock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const s = Math.floor(seconds % 60)
  const m = Math.floor(seconds / 60) % 60
  const h = Math.floor(seconds / 3600)
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0')
}

// ---- Opening a file ---------------------------------------------------

ui.file.addEventListener('change', () => ui.file.files[0] && open(ui.file.files[0]))
for (const type of ['dragenter', 'dragover']) {
  document.addEventListener(type, (event) => {
    event.preventDefault()
    ui.drop.classList.add('over')
  })
}
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) ui.drop.classList.remove('over')
})
document.addEventListener('drop', (event) => {
  event.preventDefault()
  ui.drop.classList.remove('over')
  const file = event.dataTransfer?.files[0]
  if (file) open(file)
})

for (const button of document.querySelectorAll('[data-sample]')) {
  button.addEventListener('click', async () => {
    setStatus('Fetching the test film…')
    try {
      const response = await fetch(button.dataset.sample)
      if (!response.ok) throw new Error(response.status + ' ' + response.statusText)
      open(new File([await response.blob()], button.dataset.sample.split('/').pop()))
    } catch (error) {
      setStatus('The test film could not be fetched: ' + error.message, true)
    }
  })
}

async function open(file) {
  await teardown()
  state.opened = null
  state.probe = null
  state.recorded = null
  state.error = null
  setStatus('Reading ' + file.name + '…')
  state.url = URL.createObjectURL(file)
  ui.video.src = state.url
  worker.postMessage({ type: 'open', file })
}

async function teardown() {
  state.gen++
  worker.postMessage({ type: 'stop' })
  state.playing = false
  state.clock = null
  state.ended = false
  state.drift = null
  state.worstDrift = 0
  ui.play.disabled = true
  ui.seek.disabled = true
  if (state.ctx) await state.ctx.close().catch(() => {})
  state.ctx = null
  state.node = null
  ui.video.removeAttribute('src')
  ui.video.load()
  if (state.url) URL.revokeObjectURL(state.url)
  state.url = null
}

function describeTrack(t) {
  const names = { dts: 'DTS', truehd: 'TrueHD', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', aac: 'AAC', opus: 'Opus', flac: 'FLAC' }
  const parts = [names[t.codec] ?? t.codec ?? 'unknown', t.channels + ' ch']
  if (t.language && t.language !== 'und') parts.push(t.language)
  if (t.name) parts.push(t.name)
  return parts.join(' · ')
}

function onWorker(message) {
  if ('gen' in message && message.gen !== undefined && message.gen !== state.gen) return
  switch (message.type) {
    case 'opened': return onOpened(message)
    case 'probed': return onProbed(message)
    case 'output':
      state.output = message
      ui.output.innerHTML = ''
      ui.output.append(
        message.passthrough ? message.layoutName + ', every channel' : 'Mixed to ' + message.layoutName,
        small(message.passthrough ? 'Your output takes all ' + message.labels.length + ' channels.'
          : 'Your output has ' + state.maxChannels + (message.labels.length > 2
            ? ' channels; the back pair joins the sides.' : ' channels; every channel but LFE is in the mix.')),
      )
      return
    case 'cost':
      state.cost = message.percentOfCore
      ui.cost.textContent = message.percentOfCore.toFixed(1) + '% of one core'
      return
    case 'error':
      return setStatus(message.message, true)
  }
}

function small(text) {
  const el = document.createElement('small')
  el.textContent = text
  return el
}

function onOpened(info) {
  state.opened = info
  const playable = info.tracks.filter((t) => t.decodes)
  ui.player.hidden = false
  document.body.classList.add('loaded')
  ui.drop.querySelector('.drop-title').textContent = 'Choose another file or drop it here'
  ui.duration.textContent = clock(info.duration)
  ui.seek.max = String(info.duration)
  ui.track.innerHTML = ''
  for (const t of info.tracks) {
    const option = new Option(describeTrack(t) + (t.decodes ? '' : ' (the browser plays this one itself)'), String(t.index))
    option.disabled = !t.decodes
    ui.track.append(option)
  }
  ui.trackPicker.hidden = info.tracks.length < 2
  if (!playable.length) {
    setStatus('This ' + info.container + ' file has no DTS or TrueHD track.', true)
    return
  }
  ui.track.value = String(playable[0].index)
  setStatus('Opening the ' + describeTrack(playable[0]) + ' track…')
  worker.postMessage({ type: 'probe', track: playable[0].index })
}

ui.track.addEventListener('change', () => {
  const at = currentTime()
  state.probe = null
  state.resumeAt = at
  worker.postMessage({ type: 'probe', track: Number(ui.track.value) })
})

async function onProbed(probe) {
  if (String(probe.track) !== ui.track.value) return
  const resume = state.resumeAt ?? 0
  const wasPlaying = state.playing || state.resumeAt === undefined
  state.resumeAt = undefined
  state.probe = probe
  ui.format.textContent = probe.format
  ui.channels.innerHTML = ''
  ui.channels.append(probe.layoutName + ' · ' + (probe.sampleRate / 1000) + ' kHz' + (probe.bits ? ' · ' + probe.bits + '-bit' : ''),
    small(probe.layout.map((l) => l ?? '?').join(' ')))
  ui.lossless.innerHTML = ''
  if (probe.format.startsWith('Dolby TrueHD')) {
    ui.lossless.append('Yes, TrueHD is lossless',
      small(probe.format.includes('Atmos') ? 'Atmos: the 7.1 presentation plays; height objects are not decoded.' : 'Every sample as on the disc.'))
  } else if (probe.lossless) {
    ui.lossless.append('Yes, the lossless layer is decoded', small('DTS-HD MA, bit for bit as on the disc.'))
  } else {
    ui.lossless.append('No', small('This DTS stream has no lossless layer; its lossy core plays.'))
  }
  ui.cost.textContent = '–'
  try {
    await setupAudio(probe.sampleRate)
  } catch (error) {
    setStatus('This browser cannot play audio at ' + probe.sampleRate + ' Hz here: ' + error.message, true)
    return
  }
  ui.play.disabled = false
  ui.seek.disabled = false
  setStatus('')
  start(resume, wasPlaying)
}

// ---- Sound ------------------------------------------------------------

async function setupAudio(rate) {
  if (state.ctx) await state.ctx.close().catch(() => {})
  // At the stream's own rate: the ring holds the stream's frames and the
  // browser resamples to the device once, after the mix.
  const ctx = new AudioContext({ sampleRate: rate, latencyHint: 'playback' })
  state.ctx = ctx
  const workletUrl = new URL('./worklet.js', import.meta.url)
  await ctx.audioWorklet.addModule(workletUrl)
  const max = ctx.destination.maxChannelCount || 2
  const channels = planOutput(state.probe.layout, max).labels.length
  if (channels > 2) {
    ctx.destination.channelCount = channels
    ctx.destination.channelInterpretation = 'discrete'
  }
  const node = new AudioWorkletNode(ctx, 'ring-player', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [channels],
    channelInterpretation: channels > 2 ? 'discrete' : 'speakers',
    processorOptions: { channels, capacity: Math.ceil(RING * rate) },
  })
  node.connect(ctx.destination)
  node.port.onmessage = (event) => onWorklet(event.data)
  const pipe = new MessageChannel()
  node.port.postMessage({ type: 'feed', port: pipe.port1 }, [pipe.port1])
  worker.postMessage({ type: 'feed', port: pipe.port2 }, [pipe.port2])
  const record = Number(params.get('record'))
  if (record > 0) node.port.postMessage({ type: 'record', frames: Math.round(record * rate) })
  state.node = node
  state.maxChannels = max
}

function start(time, play) {
  state.gen++
  state.clock = null
  state.ended = false
  state.drift = null
  state.worstDrift = 0
  recent.length = 0
  state.soundAt = null
  state.settleMs = null
  const rate = state.ctx.sampleRate
  const startAt = Math.round(START * rate)
  state.node.port.postMessage({ type: 'reset', gen: state.gen, startAt })
  worker.postMessage({
    type: 'play', gen: state.gen, track: Number(ui.track.value), time,
    maxChannels: state.maxChannels, ahead: Math.round(AHEAD * rate), startAt,
  })
  if (state.videoUsable) {
    ui.video.pause()
    ui.video.currentTime = time
  }
  setPlaying(play)
}

async function setPlaying(play) {
  state.playing = play
  ui.play.setAttribute('aria-pressed', String(play))
  ui.play.setAttribute('aria-label', play ? 'Pause' : 'Play')
  if (!state.ctx) return
  if (play) {
    if (state.ended) return start(0, true)
    await state.ctx.resume().catch(() => {})
    if (state.ctx.state !== 'running') {
      // No user gesture yet (a dropped file is not one): wait for Play.
      state.playing = false
      ui.play.setAttribute('aria-pressed', 'false')
      ui.play.setAttribute('aria-label', 'Play')
      setStatus('Press play to hear it.')
    } else if (ui.status.textContent === 'Press play to hear it.') setStatus('')
  } else {
    ui.video.pause()
    await state.ctx.suspend().catch(() => {})
  }
}

function onWorklet(message) {
  if (message.type === 'recorded') {
    state.recorded = message.data
    return
  }
  if (message.type === 'overflow') return setStatus('The sound buffer overflowed.', true)
  if (message.gen !== state.gen) return
  if (message.type === 'clock') {
    if (message.state === 'playing' && state.soundAt === null) {
      state.soundAt = performance.now()
      state.firstFrame = message.frame
    }
    state.clock = message
    state.underruns = message.underruns
    if (message.state === 'ended') {
      state.ended = true
      setPlaying(false)
    }
  }
}

/** The media time being heard at `at` (a performance.now() time, now by
 * default), or null before the sound starts. */
function heardTime(at = performance.now()) {
  const c = state.clock
  const ctx = state.ctx
  if (!c || !ctx || c.state !== 'playing') return null
  // getOutputTimestamp pairs a context time with the moment it reached the
  // speakers; carried forward to now, it is smooth even where the audio
  // thread renders in bursts. Without it, the context's own estimate.
  const stamp = ctx.getOutputTimestamp?.()
  const heard = stamp && stamp.contextTime > 0 && stamp.performanceTime > 0
    ? stamp.contextTime + (at - stamp.performanceTime) / 1000
    : ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0)
  const media = c.frame / ctx.sampleRate + (heard - c.time)
  // Through the output's latency the first frames are still on their way.
  return media < state.firstFrame / ctx.sampleRate ? null : media
}

function currentTime() {
  return heardTime() ?? (state.clock ? state.clock.frame / state.ctx.sampleRate : Number(ui.seek.value))
}

// ---- Transport --------------------------------------------------------

ui.play.addEventListener('click', () => setPlaying(!state.playing))
ui.seek.addEventListener('input', () => {
  state.scrubbing = true
  ui.time.textContent = clock(Number(ui.seek.value))
})
ui.seek.addEventListener('change', () => {
  state.scrubbing = false
  start(Number(ui.seek.value), state.playing)
})
document.addEventListener('keydown', (event) => {
  if (!state.probe || event.target instanceof HTMLSelectElement || event.target === ui.seek || event.metaKey || event.ctrlKey) return
  if ((event.key === ' ' && event.target === document.body) || event.key === 'k') {
    event.preventDefault()
    setPlaying(!state.playing)
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'j' || event.key === 'l') {
    event.preventDefault()
    const step = event.key.startsWith('Arrow') ? 5 : 10
    const sign = event.key === 'ArrowLeft' || event.key === 'j' ? -1 : 1
    start(Math.min(Math.max(0, currentTime() + sign * step), state.opened.duration), state.playing)
  }
})

// ---- Picture ----------------------------------------------------------

ui.video.addEventListener('loadedmetadata', () => {
  state.videoUsable = ui.video.videoWidth > 0
  showPicture()
})
ui.video.addEventListener('error', () => {
  if (!ui.video.getAttribute('src')) return
  state.videoUsable = false
  showPicture()
})

function showPicture() {
  const hasVideo = !!state.opened?.video
  const usable = state.videoUsable
  ui.screen.classList.toggle('no-picture', !usable)
  ui.note.hidden = usable
  ui.note.textContent = !hasVideo && state.opened ? 'This file has no picture.'
    : usable ? '' : 'This browser cannot show this file’s picture; the sound plays on its own.'
  if (!usable) ui.sync.textContent = '–'
}

// Keeping the video on the sound's clock. Drift is taken out by changing
// the video's rate in proportion (a muted video at 0.8x to 1.25x for a
// moment looks no different); only a drift past half a second, after a
// stall, makes it jump. Where the browser reports each frame as it is
// shown (requestVideoFrameCallback), drift is measured per frame: the
// frame's own time against the sound heard at the moment it is shown.
// Otherwise from currentTime, which some browsers step a frame at a time.
const perFrame = 'requestVideoFrameCallback' in HTMLVideoElement.prototype

// Readings jitter by a frame's worth in some browsers, and one in a while
// is far off; the median of the last five rides over both.
const recent = []

function steer(videoTime, heard) {
  const video = ui.video
  recent.push(videoTime - heard)
  if (recent.length > 5) recent.shift()
  const drift = [...recent].sort((a, b) => a - b)[recent.length >> 1]
  if (Math.abs(drift) > SYNC_SEEK) {
    recent.length = 0
    video.playbackRate = 1
    video.currentTime = heardTime() ?? heard
    return
  }
  video.playbackRate = Math.abs(drift) < 0.005 ? 1 : Math.min(1.25, Math.max(0.8, 1 - drift * 3))
  state.drift = drift
  state.driftLog.push([Math.round(performance.now() - (state.soundAt ?? 0)), Math.round(drift * 1000)])
  if (state.driftLog.length > 200) state.driftLog.shift()
  if (state.settleMs === null && Math.abs(drift) < IN_STEP && state.soundAt !== null) state.settleMs = performance.now() - state.soundAt
  if (state.settleMs !== null) state.worstDrift = Math.max(state.worstDrift, Math.abs(drift))
  const ms = Math.round(drift * 1000)
  ui.sync.textContent = Math.abs(ms) <= 1 ? 'In step' : Math.abs(ms) + ' ms ' + (ms > 0 ? 'ahead' : 'behind')
}

function onFrame(_now, frame) {
  ui.video.requestVideoFrameCallback(onFrame)
  if (!state.videoUsable || !state.playing || ui.video.seeking || ui.video.paused) return
  const heard = heardTime(frame.expectedDisplayTime)
  if (heard !== null) steer(frame.mediaTime, heard)
}
if (perFrame) ui.video.requestVideoFrameCallback(onFrame)

// Every animation frame: move the position; start, stop or steer the video.
function tick() {
  requestAnimationFrame(tick)
  const heard = heardTime()
  if (state.opened && !state.scrubbing) {
    const t = heard ?? currentTime()
    ui.seek.value = String(t)
    ui.time.textContent = clock(t)
    ui.seek.setAttribute('aria-valuetext', clock(t) + ' of ' + clock(state.opened.duration))
  }
  const video = ui.video
  if (!state.videoUsable) return
  if (heard === null || !state.playing) {
    if (!video.paused) video.pause()
    return
  }
  if (video.seeking) return
  if (video.paused) {
    video.playbackRate = 1
    if (Math.abs(video.currentTime - heard) > SYNC_SEEK) video.currentTime = heard
    video.play().catch(() => {})
    return
  }
  if (!perFrame) steer(video.currentTime, heard)
}
requestAnimationFrame(tick)
