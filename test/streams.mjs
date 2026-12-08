// Splitting raw DTS and TrueHD streams into frames, and the gap check the
// tests share. Not part of the package.

/** Raw DTS: frames start at the core sync word 7FFE8001. */
export function dtsFrames(buf) {
  const starts = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === 0x7f && buf[i + 1] === 0xfe && buf[i + 2] === 0x80 && buf[i + 3] === 0x01) starts.push(i)
  }
  return starts.map((s, k) => buf.subarray(s, starts[k + 1] ?? buf.length))
}

/** Raw TrueHD: each access unit starts with its length in 16-bit words. */
export function truehdUnits(buf) {
  const units = []
  for (let i = 0; i + 2 <= buf.length; ) {
    const len = (((buf[i] & 0x0f) << 8) | buf[i + 1]) * 2
    if (len === 0) break
    units.push(buf.subarray(i, i + len))
    i += len
  }
  return units
}

/**
 * The largest difference between a sample and the one `period` samples
 * before it, from `from` on. For a tone whose period is a whole number of
 * samples this is the codec's noise; a sample lost or doubled anywhere
 * makes it about the tone's amplitude times 2 pi / period.
 */
export function periodJump(samples, period, from = 0) {
  let worst = 0
  for (let i = Math.max(from, period); i < samples.length; i++) {
    const d = Math.abs(samples[i] - samples[i - period])
    if (d > worst) worst = d
  }
  return worst
}
