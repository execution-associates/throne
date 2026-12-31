/** Windowed-sinc low-pass filter at each fractional output position. Keep the
 * delay line and integer phase across render quanta, including at 44.1 kHz. */
export const resampler = (rate: number, emit: (pcm: ArrayBuffer) => void) => {
  const target = 16000
  const taps = 64
  const cutoff = 0.43 * Math.min(1, target / rate)
  const filters = Array.from({ length: 161 }, (_, phase) => {
    const coefficients = new Float32Array(taps)
    let sum = 0
    for (let i = 0; i < taps; i++) {
      const x = i - (taps - 1) / 2 - phase / 160
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x)
      const weight = sinc * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)))
      coefficients[i] = weight
      sum += weight
    }
    return coefficients.map((weight) => weight / sum)
  })
  const history = new Float32Array(taps)
  let cursor = 0
  let phase = 0
  let frame = new DataView(new ArrayBuffer(640)) // 20 ms of S16_LE
  let offset = 0
  return (block: Float32Array) => {
    for (const sample of block) {
      history[cursor] = sample
      cursor = (cursor + 1) % taps
      phase += target
      while (phase >= rate) {
        phase -= rate
        const weights = filters[Math.round((phase * 160) / target)]!
        let value = 0
        for (let i = 0; i < taps; i++)
          value += weights[i]! * history[(cursor - 1 - i + taps) % taps]!
        frame.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(value * 32768))), true)
        offset += 2
        if (offset === frame.byteLength) {
          emit(frame.buffer)
          frame = new DataView(new ArrayBuffer(640))
          offset = 0
        }
      }
    }
  }
}
