// Plays decoded PCM from a ring buffer, 128 frames per render quantum,
// so frames decoded separately come out as one unbroken signal. The
// decoding Worker writes into the ring through a MessagePort of its own;
// the page only resets it (a seek, a new track) and reads its clock.
//
// Clock: every report pairs the media frame about to play with the
// context time it plays at. The page turns that into the media time being
// heard (minus the output latency) and steers the video to it.

const REPORT_EVERY = 0.05 // seconds of context time

class RingPlayer extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { channels, capacity } = options.processorOptions
    this.capacity = capacity
    this.ring = Array.from({ length: channels }, () => new Float32Array(capacity))
    this.read = 0 // frames played since the last reset
    this.write = 0 // frames received since the last reset
    this.frame = 0 // media frame (at the stream's rate) of the next frame to play
    this.gen = -1
    this.state = 'idle' // idle | buffering | playing | ended
    this.startAt = 0 // frames to hold before playing
    this.ended = false
    this.underruns = 0
    this.lastReport = -1
    this.record = null
    this.feed = null
    this.port.onmessage = (event) => this.control(event.data)
  }

  control(message) {
    if (message.type === 'feed') {
      this.feed = message.port
      this.feed.onmessage = (event) => this.receive(event.data)
    } else if (message.type === 'reset') {
      this.reset(message.gen, message.startAt)
    } else if (message.type === 'record') {
      // For tests: keep the first frames played, every channel.
      this.record = { frames: message.frames, at: 0, data: this.ring.map(() => new Float32Array(message.frames)) }
    }
  }

  // A seek or a new track: a new generation, numbered by the page. The page
  // tells the worklet and the Worker at once, and the two ports keep no
  // order between them, so the Worker's first chunk can arrive before the
  // page's reset: whichever comes first resets, the other finds it done.
  reset(gen, startAt) {
    if (gen <= this.gen) return
    this.gen = gen
    this.read = 0
    this.write = 0
    this.ended = false
    this.startAt = startAt
    this.state = 'buffering'
    this.report(true)
  }

  receive(message) {
    this.reset(message.gen, message.startAt)
    if (message.gen !== this.gen) return
    if (message.type === 'end') {
      this.ended = true
      return
    }
    const { channels, startFrame } = message
    if (this.write === 0) this.frame = startFrame
    const n = channels[0].length
    if (this.write - this.read + n > this.capacity) {
      // The Worker keeps well under capacity; this would be a bug.
      this.port.postMessage({ type: 'overflow', gen: this.gen })
      return
    }
    const at = this.write % this.capacity
    const first = Math.min(n, this.capacity - at)
    for (let c = 0; c < this.ring.length; c++) {
      const from = channels[c]
      this.ring[c].set(from.subarray(0, first), at)
      if (first < n) this.ring[c].set(from.subarray(first), 0)
    }
    this.write += n
  }

  report(force) {
    if (!force && currentTime - this.lastReport < REPORT_EVERY) return
    this.lastReport = currentTime
    const message = {
      type: 'clock', gen: this.gen, state: this.state, frame: this.frame, time: currentTime,
      buffered: this.write - this.read, underruns: this.underruns,
    }
    this.port.postMessage(message)
    this.feed?.postMessage({ type: 'read', gen: this.gen, read: this.read })
  }

  copy(out, from, count, to) {
    const at = from % this.capacity
    const first = Math.min(count, this.capacity - at)
    for (let c = 0; c < out.length; c++) {
      const ring = this.ring[c]
      out[c].set(ring.subarray(at, at + first), to)
      if (first < count) out[c].set(ring.subarray(0, count - first), to + first)
    }
    if (this.record && this.record.at < this.record.frames) {
      const take = Math.min(count, this.record.frames - this.record.at)
      for (let c = 0; c < out.length; c++) this.record.data[c].set(out[c].subarray(to, to + take), this.record.at)
      this.record.at += take
      if (this.record.at === this.record.frames) this.port.postMessage({ type: 'recorded', data: this.record.data })
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0]
    const quantum = out[0].length
    // Before this quantum's frames move: `frame` plays at `currentTime`.
    this.report(false)
    const available = this.write - this.read
    if (this.state === 'buffering' && (available >= this.startAt || (this.ended && available > 0))) {
      this.state = 'playing'
      this.report(true)
    }
    if (this.state === 'playing') {
      if (available >= quantum) {
        this.copy(out, this.read, quantum, 0)
        this.read += quantum
        this.frame += quantum
      } else if (this.ended) {
        this.copy(out, this.read, available, 0)
        this.read += available
        this.frame += available
        this.state = 'ended'
        this.report(true)
      } else {
        // Ran dry: silence until a little has built up again. The clock
        // stops with it, and the video waits.
        this.underruns++
        this.state = 'buffering'
        this.startAt = Math.min(this.capacity / 4, sampleRate / 5)
        this.report(true)
      }
    }
    return true
  }
}

registerProcessor('ring-player', RingPlayer)
