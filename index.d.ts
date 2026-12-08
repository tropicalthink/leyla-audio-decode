export interface DecodedAudio {
  /** Planar float PCM, one array per channel, in -1..1. */
  channels: Float32Array[]
  sampleRate: number
  /** Each channel's position (FL, FR, FC, LFE, BL, BR, SL, SR, ...), or null when the stream does not say. */
  layout: (string | null)[]
  /** Bits per sample the stream carries (16 or 24). */
  bits: number
}

export interface Decoder {
  decode(data: Uint8Array): DecodedAudio
  free(): void
}

export function createDecoder(codec: 'dts' | 'truehd', options?: { coreOnly?: boolean }): Promise<Decoder>
