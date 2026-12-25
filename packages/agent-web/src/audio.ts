export const RATE = 16_000

/** Speech is loud and quiet by turns; silence is only quiet and a fan or a road is even. */
export function hasVoice(samples: Float32Array) {
  const size = RATE / 50
  const levels = Array.from({ length: Math.floor(samples.length / size) }, (_, i) => {
    const frame = samples.subarray(i * size, (i + 1) * size)
    return Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / size)
  }).sort((a, b) => a - b)
  if (levels.length < 10) return false
  const loud = levels[Math.floor(levels.length * 0.95)]!
  const quiet = levels[Math.floor(levels.length * 0.1)]!
  return loud > 0.008 && loud > quiet * 2.5
}

export function wav(samples: Float32Array) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const text = (at: number, value: string) => [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)))
  text(0, "RIFF")
  view.setUint32(4, 36 + samples.length * 2, true)
  text(8, "WAVEfmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, "data")
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, value)) * 0x7fff, true))
  return new Uint8Array(view.buffer)
}
