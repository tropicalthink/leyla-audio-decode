export interface DecodedAudio {
  /** Planar float PCM, one array per channel, in -1..1. Empty while a
   * TrueHD decoder waits for its first major sync. */
  channels: Float32Array[]
  sampleRate: number
  /** Each channel's position (FL, FR, FC, LFE, BL, BR, SL, SR, ...), or null when the stream does not say. */
  layout: (string | null)[]
  /** Bits per sample the stream carries (16 or 24), or 0 when it does not say (a DTS core). */
  bits: number
  /** What the decoder decoded, from its profile: 'DTS', 'DTS-HD Master Audio',
   * 'DTS-HD Master Audio + DTS:X', 'Dolby TrueHD', 'Dolby TrueHD + Atmos', ... */
  format: string
  /** True when the output is the lossless signal: TrueHD always, DTS when the
   * DTS-HD MA lossless layer was decoded (not with coreOnly, and not when that
   * layer failed to decode and the decoder fell back to the core). */
  lossless: boolean
}

export interface Decoder {
  /** Decode one frame: an MP4 or Matroska sample, a raw DTS frame or a TrueHD access unit. Throws on a frame the decoder rejects. */
  decode(data: Uint8Array): DecodedAudio
  /** Release the decoder's memory. Safe to call twice. */
  free(): void
}

/** Receive FFmpeg's log lines (skipped or concealed frames) from every decoder; null drops them, the default. */
export function setLogHandler(handler: ((line: string) => void) | null): void

export function createDecoder(codec: 'dts' | 'truehd', options?: { coreOnly?: boolean }): Promise<Decoder>
