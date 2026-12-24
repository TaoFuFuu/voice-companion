// 能量 VAD：输入 PCM16LE 单声道 16k，输出 speech_start / speech_end / speech_discard。
// 只做分段；识别交给云端 ASR。

export function pcm16Rms(buf) {
  const n = Math.floor(buf.length / 2)
  if (!n) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    const s = buf.readInt16LE(i * 2) / 32768
    sum += s * s
  }
  return Math.sqrt(sum / n)
}

export function pcm16ToWav(pcm, sampleRate = 16000) {
  const data = pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm
  const out = Buffer.alloc(44 + data.length)
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + data.length, 4)
  out.write('WAVE', 8)
  out.write('fmt ', 12)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(data.length, 40)
  data.copy(out, 44)
  return out
}

export class EnergyVad {
  constructor(opts = {}) {
    this.sampleRate = Number(opts.sampleRate) || 16000
    this.frameMs = 20
    this.frameSamples = Math.round(this.sampleRate * this.frameMs / 1000)
    this.frameBytes = this.frameSamples * 2
    this.vadThreshold = Number(opts.vadThreshold) || 0.02
    this.bargeThreshold = Number(opts.bargeInThreshold) || 0.045
    this.silenceMs = Number(opts.silenceMs) || 750
    this.minSpeechMs = Number(opts.minSpeechMs) || 240
    this.maxUtteranceMs = Number(opts.maxUtteranceMs) || 25000
    this.preRollFrames = Math.ceil((Number(opts.preRollMs) || 240) / this.frameMs)
    this.bargeStartFrames = Math.max(3, Math.ceil((Number(opts.bargeInMs) || 260) / this.frameMs))
    this.reset()
  }

  reset() {
    this.leftover = Buffer.alloc(0)
    this._clearUtterance()
  }

  _clearUtterance() {
    this.state = 'idle'
    this.ring = []
    this.speechFrames = 0
    this.utteranceFrames = []
    this.utteranceMs = 0
    this.voicedFrames = 0
    this.silenceFrames = 0
  }

  get active() {
    return this.state === 'speech'
  }

  /**
   * @param {Buffer} buf PCM16LE
   * @param {{threshold?: number, startFrames?: number}} [opts]
   * @returns {Array<{type:string, pcm?:Buffer, durationMs?:number}>}
   */
  push(buf, opts = {}) {
    if (!buf || !buf.length) return []
    const threshold = Number(opts.threshold) || this.vadThreshold
    const needFrames = Number(opts.startFrames) || 3
    const events = []
    const data = this.leftover.length ? Buffer.concat([this.leftover, buf]) : buf
    this.leftover = Buffer.alloc(0)
    let off = 0
    while (off + this.frameBytes <= data.length) {
      const frame = data.subarray(off, off + this.frameBytes)
      off += this.frameBytes
      const rms = pcm16Rms(frame)
      if (this.state === 'idle') {
        this.ring.push(Buffer.from(frame))
        while (this.ring.length > this.preRollFrames + needFrames) this.ring.shift()
        if (rms >= threshold) this.speechFrames++
        else this.speechFrames = 0
        if (this.speechFrames >= needFrames) {
          this.state = 'speech'
          this.utteranceFrames = this.ring.slice()
          this.utteranceMs = this.utteranceFrames.length * this.frameMs
          this.voicedFrames = this.speechFrames
          this.silenceFrames = 0
          events.push({ type: 'speech_start' })
        }
      } else {
        this.utteranceFrames.push(Buffer.from(frame))
        this.utteranceMs += this.frameMs
        if (rms >= threshold * 0.75) {
          this.voicedFrames++
          this.silenceFrames = 0
        } else {
          this.silenceFrames++
        }
        const doneBySilence = this.silenceFrames * this.frameMs >= this.silenceMs
        const doneByMax = this.utteranceMs >= this.maxUtteranceMs
        if (doneBySilence || doneByMax) {
          const voicedMs = this.voicedFrames * this.frameMs
          if (voicedMs >= this.minSpeechMs) {
            events.push({
              type: 'speech_end',
              pcm: Buffer.concat(this.utteranceFrames),
              durationMs: this.utteranceMs,
              cut: doneByMax && !doneBySilence,
            })
          } else {
            events.push({ type: 'speech_discard', durationMs: this.utteranceMs })
          }
          this._clearUtterance()
        }
      }
    }
    if (off < data.length) this.leftover = Buffer.from(data.subarray(off))
    return events
  }
}
