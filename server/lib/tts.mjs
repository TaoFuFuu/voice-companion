// 云端 TTS：OpenAI 兼容 /audio/speech（硅基流动 CosyVoice2 等；
// 想用克隆音色：先在云平台控制台/复刻接口生成 voice_id，把它填进 config.tts.voice）
import { VoiceError, joinEndpoint, readableError } from './llm.mjs'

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
