import { resampler } from "./resample.ts"

declare const sampleRate: number
declare const currentTime: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

class MicrophoneProcessor extends AudioWorkletProcessor {
  private start: number | undefined
  private readonly push = resampler(sampleRate, (pcm) => {
    this.port.postMessage({ pcm, start: this.start }, [pcm])
    this.start = this.start! + 0.02
  })

  process(inputs: Float32Array[][]) {
    const mono = inputs[0]?.[0]
    if (mono) {
      this.start ??= currentTime
      this.push(mono)
    }
    return true
  }
}

registerProcessor("terminal-microphone", MicrophoneProcessor)
