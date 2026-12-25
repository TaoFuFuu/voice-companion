// 轻量 WAV 工具：解析 16-bit PCM WAV、分析首尾静音、裁剪多余的头尾空白。
// 纯 JS，不依赖 ffmpeg。只处理单声道 16-bit PCM；其他格式原样放行。

export function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null
  let off = 12
  let fmt = null
  let data = null
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    const body = off + 8
    const avail = Math.min(size, buf.length - body)
    if (id === 'fmt ' && avail >= 16) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        byteRate: buf.readUInt32LE(body + 8),
        blockAlign: buf.readUInt16LE(body + 12),
        bitsPerSample: buf.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = buf.subarray(body, body + avail)
    }
    off = body + size + (size & 1)
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.bitsPerSample !== 16 || fmt.channels < 1) return null
  return { ...fmt, data }
}

export function encodeWav(pcm, sampleRate = 24000, channels = 1) {
  const data = pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm
  const out = Buffer.alloc(44 + data.length)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(36 + data.length, 4)
  out.write('WAVE', 8, 'ascii')
  out.write('fmt ', 12, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(channels, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * channels * 2, 28)
  out.writeUInt16LE(channels * 2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(data.length, 40)
  data.copy(out, 44)
  return out
}

/**
 * 分析 WAV 首尾：找出第一/最后一个有声帧（20ms RMS ≥ 0.006），并数末尾连续安静帧
 * （RMS < 0.008）。正常合成结尾应至少带 2 个安静帧（40ms）；不足视为被截断。
 */
export function analyzeSpeechWav(buf, opts = {}) {
  const wav = parseWav(buf)
  if (!wav || wav.channels !== 1) return null
  const frameSamples = Math.max(1, Math.round(wav.sampleRate * (Number(opts.frameMs) || 20) / 1000))
  const frameBytes = frameSamples * 2
  const rms = []
  for (let off = 0; off + frameBytes <= wav.data.length; off += frameBytes) {
    let sum = 0
    for (let i = 0; i < frameSamples; i++) {
      const v = wav.data.readInt16LE(off + i * 2) / 32768
      sum += v * v
    }
    rms.push(Math.sqrt(sum / frameSamples))
  }
  const total = rms.length
  const loud = Number(opts.voicedThreshold) || 0.006
  const quiet = Number(opts.quietThreshold) || 0.008
  let first = -1
  let last = -1
  for (let i = 0; i < total; i++) {
    if (rms[i] >= loud) {
      if (first < 0) first = i
      last = i
    }
  }
  if (first < 0) {
    return { wav, frameBytes, voiced: false, truncated: false, quietTailFrames: total, first: -1, last: -1, total, startFrame: 0, endFrame: total }
  }
  let quietTailFrames = 0
  for (let i = total - 1; i >= 0 && rms[i] < quiet; i--) quietTailFrames++
  const minQuietFrames = Number(opts.minTailQuietFrames) || 2
  const truncated = quietTailFrames < minQuietFrames
  const preFrames = Math.round((Number(opts.leadMs) || 80) / (Number(opts.frameMs) || 20))
  const postFrames = Math.round((Number(opts.tailMs) || 140) / (Number(opts.frameMs) || 20))
  const startFrame = Math.max(0, first - preFrames)
  const endFrame = Math.min(total, last + 1 + postFrames)
  return { wav, frameBytes, voiced: true, truncated, quietTailFrames, first, last, total, startFrame, endFrame }
}

/** 按分析结果裁剪头尾静音，重新包一个 44 字节 WAV 头；无需裁剪时原样返回。 */
export function trimSpeechWav(buf, analysis) {
  const a = analysis || analyzeSpeechWav(buf)
  if (!a || !a.voiced) return buf
  if (a.startFrame === 0 && a.endFrame === a.total) return buf
  const frameBytes = a.frameBytes
  const start = a.startFrame * frameBytes
  const end = Math.min(a.wav.data.length, a.endFrame * frameBytes)
  if (end <= start) return buf
  return encodeWav(a.wav.data.subarray(start, end), a.wav.sampleRate, a.wav.channels)
}
