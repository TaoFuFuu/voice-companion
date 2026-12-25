// 云端 TTS：OpenAI 兼容 /audio/speech（硅基流动 CosyVoice2 等；
// 想用克隆音色：先在云平台控制台/复刻接口生成 voice_id，把它填进 config.tts.voice）
import { VoiceError, joinEndpoint, readableError } from './llm.mjs'
import { analyzeSpeechWav, trimSpeechWav } from './wav.mjs'

function mimeFor(format, headerMime) {
  if (headerMime && /^audio\//i.test(headerMime)) return headerMime.split(';')[0].trim()
  const f = String(format || 'mp3').toLowerCase()
  if (f === 'wav') return 'audio/wav'
  if (f === 'opus') return 'audio/ogg'
  if (f === 'pcm') return 'audio/pcm'
  if (f === 'flac') return 'audio/flac'
  if (f === 'aac') return 'audio/aac'
  return 'audio/mpeg'
}

export async function synthesize(config, text, { signal, timeoutMs } = {}) {
  const c = config.tts || {}
  if (!c.baseUrl || !c.model) throw new VoiceError('TTS 未配置：请在 data/config.json 填 tts.baseUrl、tts.model 和 tts.voice', 'TTS_CONFIG')
  const clean = String(text || '').trim()
  if (!clean) throw new VoiceError('TTS 文本为空', 'TTS_EMPTY')
  const url = joinEndpoint(c.baseUrl, '/audio/speech')
  const headers = { 'content-type': 'application/json', accept: 'audio/*, application/json' }
  if (c.apiKey) headers.authorization = `Bearer ${c.apiKey}`
  const body = {
    model: c.model,
    input: clean,
    response_format: c.format || 'mp3',
    ...(c.voice ? { voice: c.voice } : {}),
    ...(Number(c.speed) && Number(c.speed) !== 1 ? { speed: Number(c.speed) } : {}),
    ...(c.extraBody && typeof c.extraBody === 'object' ? c.extraBody : {}),
  }
  const tmo = Math.max(2000, Number(timeoutMs || c.timeoutMs) || 30000)
  const signals = [AbortSignal.timeout(tmo)]
  if (signal) signals.push(signal)
  const ca = AbortSignal.any ? AbortSignal.any(signals) : signals[0]
  let resp
  try {
    resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ca })
  } catch (e) {
    if (e?.name === 'TimeoutError') throw new VoiceError(`TTS 请求超时（${Math.round(tmo / 1000)} 秒）`, 'TTS_TIMEOUT')
    if (e?.name === 'AbortError' || signal?.aborted) { const err = new Error('已取消'); err.name = 'AbortError'; throw err }
    throw new VoiceError(`TTS 连接失败：${readableError(e)}`, 'TTS_NETWORK')
  }
  if (!resp.ok) {
    const t = await resp.text().catch(() => '')
    let msg = t.replace(/\s+/g, ' ').slice(0, 400)
    try { const j = JSON.parse(t); msg = j?.error?.message || j?.message || msg } catch {}
    throw new VoiceError(`TTS HTTP ${resp.status}：${msg || resp.statusText}`, 'TTS_HTTP')
  }
  const ct = (resp.headers.get('content-type') || '').toLowerCase()
  let audio = Buffer.from(await resp.arrayBuffer())
  if (!audio.length) throw new VoiceError('TTS 返回了空音频', 'TTS_EMPTY_AUDIO')
  if (ct.includes('application/json')) {
    // 少数兼容网关会回 JSON（base64 音频或错误）
    let j
    try { j = JSON.parse(audio.toString('utf8')) } catch { throw new VoiceError('TTS 返回了无法识别的 JSON', 'TTS_BAD_RESPONSE') }
    const b64 = j?.audio?.data || j?.audio || j?.data?.[0]?.b64_audio || j?.b64_audio
    if (typeof b64 === 'string' && b64.length > 32) audio = Buffer.from(b64, 'base64')
    else {
      let msg = j?.error?.message || j?.message || j?.error?.code || JSON.stringify(j).slice(0, 300)
      throw new VoiceError('TTS 没有返回音频：' + String(msg).slice(0, 300), 'TTS_BAD_RESPONSE')
    }
  }
  return { audio, mime: mimeFor(c.format, ct) }
}

/**
 * 合成并检查尾音：CosyVoice2 在语速 >1（偶尔原速也会）时，输出可能在最后一个字中途戛然而止
 * （WAV 末尾没有安静帧，最后一帧 RMS 仍然很高）。检测到截断就重试，最多 3 次；同时裁掉句首
 * 过长的静音（常见 0.5–1 秒）和句尾多余空白，只留很短的自然停顿，避免逐句播放时一顿一顿。
 * 非 WAV 输出或解析失败时原样返回，不做任何改动。
 */
export async function synthesizeSpeech(config, text, opts = {}) {
  const maxAttempts = Math.max(1, Math.min(4, Number(opts.attempts || config.tts?.tailRetries) || 3))
  let best = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const r = await synthesize(config, text, opts)
    const a = analyzeSpeechWav(r.audio)
    if (!a) return { ...r, attempts: attempt, truncated: false }
    const score = a.voiced ? a.quietTailFrames : Number.MAX_SAFE_INTEGER
    if (!a.voiced || !a.truncated) {
      return {
        audio: trimSpeechWav(r.audio, a),
        mime: r.mime,
        attempts: attempt,
        truncated: false,
        quietTailFrames: a.quietTailFrames,
      }
    }
    if (!best || score > best.score) best = { r, a, score }
  }
  return {
    audio: trimSpeechWav(best.r.audio, best.a),
    mime: best.r.mime,
    attempts: maxAttempts,
    truncated: true,
    quietTailFrames: best.a.quietTailFrames,
  }
}
