// 云端 ASR：OpenAI 兼容 /audio/transcriptions（硅基流动 SenseVoiceSmall、Whisper 等）
import { VoiceError, joinEndpoint, readableError } from './llm.mjs'

function pickText(obj) {
  if (!obj) return ''
  if (typeof obj === 'string') return obj
  if (typeof obj.text === 'string') return obj.text
  if (typeof obj.result === 'string') return obj.result
  if (typeof obj.transcript === 'string') return obj.transcript
  if (typeof obj?.data?.text === 'string') return obj.data.text
  if (typeof obj?.output?.text === 'string') return obj.output.text
  if (Array.isArray(obj?.segments)) return obj.segments.map((s) => s?.text || '').join('')
  if (Array.isArray(obj?.data?.results)) return obj.data.results.map((s) => s?.text || s?.transcript || '').join('')
  return ''
}

export async function transcribe(config, wavBuffer, { signal, filename = 'speech.wav', timeoutMs } = {}) {
  const c = config.asr || {}
  if (!c.baseUrl || !c.model) throw new VoiceError('ASR 未配置：请在 data/config.json 填 asr.baseUrl 和 asr.model', 'ASR_CONFIG')
  if (!wavBuffer || !wavBuffer.length) throw new VoiceError('没有可识别的音频', 'ASR_EMPTY_AUDIO')
  const url = joinEndpoint(c.baseUrl, '/audio/transcriptions')
  const form = new FormData()
  form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), filename)
  form.append('model', c.model)
  if (c.language) form.append('language', c.language)
  const headers = {}
  if (c.apiKey) headers.authorization = `Bearer ${c.apiKey}`
  const tmo = Math.max(2000, Number(timeoutMs || c.timeoutMs) || 30000)
  const signals = [AbortSignal.timeout(tmo)]
  if (signal) signals.push(signal)
  const ca = AbortSignal.any ? AbortSignal.any(signals) : signals[0]
  let resp
  try {
    resp = await fetch(url, { method: 'POST', headers, body: form, signal: ca })
  } catch (e) {
    if (e?.name === 'TimeoutError') throw new VoiceError(`ASR 请求超时（${Math.round(tmo / 1000)} 秒）`, 'ASR_TIMEOUT')
    if (e?.name === 'AbortError' || signal?.aborted) { const err = new Error('已取消'); err.name = 'AbortError'; throw err }
    throw new VoiceError(`ASR 连接失败：${readableError(e)}`, 'ASR_NETWORK')
  }
  const text = await resp.text().catch(() => '')
  if (!resp.ok) {
    let msg = text.replace(/\s+/g, ' ').slice(0, 400)
    try {
      const j = JSON.parse(text)
      msg = j?.error?.message || j?.message || msg
    } catch {}
    throw new VoiceError(`ASR HTTP ${resp.status}：${msg || resp.statusText}`, 'ASR_HTTP')
  }
  let obj
  try { obj = JSON.parse(text) } catch { throw new VoiceError('ASR 返回不是有效 JSON：' + text.slice(0, 160), 'ASR_BAD_RESPONSE') }
  return pickText(obj).trim()
}
