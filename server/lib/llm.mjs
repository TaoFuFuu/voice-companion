// 云端 LLM（OpenAI 兼容 /chat/completions，支持 SSE 流式）
const ERROR_TEXT_LIMIT = 600

export class VoiceError extends Error {
  constructor(message, code = 'ERROR') {
    super(message)
    this.name = 'VoiceError'
    this.code = code
  }
}

export function joinEndpoint(baseUrl, suffix) {
  const b = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!b) return ''
  if (b.endsWith(suffix)) return b
  return b + suffix
}

function extractErrorText(text) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  try {
    const j = JSON.parse(raw)
    const m = j?.error?.message || j?.message || j?.error || j?.msg
    if (typeof m === 'string') return m.slice(0, ERROR_TEXT_LIMIT)
    return JSON.stringify(m ?? j).slice(0, ERROR_TEXT_LIMIT)
  } catch {
    return raw.replace(/\s+/g, ' ').slice(0, ERROR_TEXT_LIMIT)
  }
}

export function readableError(e) {
  if (!e) return '未知错误'
  if (e.name === 'AbortError') return '已取消'
  if (e.name === 'TimeoutError') return '请求超时'
  const msg = String(e.message || e)
  return msg.slice(0, 500)
}

function contentToText(c) {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    return c.map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part.text === 'string') return part.text
      return ''
    }).join('')
  }
  return ''
}

/**
 * 流式调用 OpenAI 兼容 Chat Completions。
 * @returns {Promise<string>} 完整回复文本
 */
export async function streamChat(config, messages, { signal, timeoutMs, onDelta } = {}) {
  const c = config.llm || {}
  if (!c.baseUrl || !c.model) throw new VoiceError('LLM 未配置：请在 data/config.json 填 llm.baseUrl 和 llm.model', 'LLM_CONFIG')
  const url = joinEndpoint(c.baseUrl, '/chat/completions')
  const extraHeaders = {}
  if (c.extraHeaders && typeof c.extraHeaders === 'object' && !Array.isArray(c.extraHeaders)) {
    for (const [k, v] of Object.entries(c.extraHeaders)) {
      if (/^[A-Za-z0-9-]+$/.test(k) && typeof v === 'string' && !/[\r\n]/.test(v) && v.length <= 1024) extraHeaders[k] = v
    }
  }
  const headers = { ...extraHeaders, 'content-type': 'application/json' }
  if (c.apiKey) headers.authorization = `Bearer ${c.apiKey}`

  const body = {
    model: c.model,
    messages,
    stream: c.stream !== false,
    temperature: Number.isFinite(Number(c.temperature)) ? Number(c.temperature) : 0.75,
    max_tokens: Number.isFinite(Number(c.maxTokens)) ? Number(c.maxTokens) : 800,
    ...(c.extraBody && typeof c.extraBody === 'object' ? c.extraBody : {}),
  }

  const controller = new AbortController()
  let timeoutHit = false
  let extAborted = false
  const tmo = Math.max(2000, Number(timeoutMs || c.timeoutMs) || 60000)
  let timer = null
  const arm = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timeoutHit = true
      try { controller.abort() } catch {}
    }, tmo)
  }
  const onExternal = () => {
    extAborted = true
    try { controller.abort() } catch {}
  }
  if (signal) {
    if (signal.aborted) { extAborted = true; controller.abort() }
    else signal.addEventListener('abort', onExternal, { once: true })
  }
  arm()

  let resp
  try {
    resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal })
  } catch (e) {
    if (timer) clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternal)
    if (extAborted) { const err = new Error('已取消'); err.name = 'AbortError'; throw err }
    if (timeoutHit) throw new VoiceError(`LLM 请求超时（${Math.round(tmo / 1000)} 秒）`, 'LLM_TIMEOUT')
    throw new VoiceError(`LLM 连接失败：${readableError(e)}`, 'LLM_NETWORK')
  }

  try {
    if (!resp.ok) {
      const t = await resp.text().catch(() => '')
      throw new VoiceError(`LLM HTTP ${resp.status}：${extractErrorText(t) || resp.statusText}`, 'LLM_HTTP')
    }
    const ct = (resp.headers.get('content-type') || '').toLowerCase()
    let full = ''
    const emit = async (delta) => {
      if (!delta) return
      full += delta
      if (onDelta) await onDelta(delta)
    }

    if (ct.includes('text/event-stream')) {
      const reader = resp.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buf = ''
      let done = false
      while (!done) {
        const { value, done: rd } = await reader.read()
        if (rd) break
        arm()
        buf += decoder.decode(value, { stream: true })
        let nl = buf.indexOf('\n')
        while (nl >= 0) {
          const rawLine = buf.slice(0, nl).replace(/\r$/, '')
          buf = buf.slice(nl + 1)
          nl = buf.indexOf('\n')
          const line = rawLine.trim()
          if (!line || line.startsWith(':')) continue
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') { done = true; break }
          let obj
          try { obj = JSON.parse(data) } catch { continue }
          if (obj?.error) throw new VoiceError('LLM 返回错误：' + (typeof obj.error === 'string' ? obj.error : (obj.error.message || JSON.stringify(obj.error))).slice(0, 300), 'LLM_STREAM')
          const choice = obj?.choices?.[0]
          const d = contentToText(choice?.delta?.content ?? choice?.message?.content)
          if (d) await emit(d)
        }
      }
      if (done) { try { await reader.cancel() } catch {} }
      if (!done && buf.trim()) {
        // 最后一行可能没换行
        const line = buf.trim()
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim()
          if (data && data !== '[DONE]') {
            try {
              const obj = JSON.parse(data)
              const choice = obj?.choices?.[0]
              const d = contentToText(choice?.delta?.content ?? choice?.message?.content)
              if (d) await emit(d)
            } catch {}
          }
        }
      }
    } else {
      const text = await resp.text()
      arm()
      const trimmed = text.trim()
      if (trimmed.startsWith('data:') || trimmed.startsWith('event:')) {
        // 有些兼容网关用 text/plain 返回 SSE
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') continue
          let obj
          try { obj = JSON.parse(data) } catch { continue }
          if (obj?.error) throw new VoiceError('LLM 返回错误：' + extractErrorText(JSON.stringify(obj)), 'LLM_STREAM')
          const choice = obj?.choices?.[0]
          const d = contentToText(choice?.delta?.content ?? choice?.message?.content)
          if (d) await emit(d)
        }
        if (!full.trim()) throw new VoiceError('LLM 返回了空内容', 'LLM_EMPTY')
        return full
      }
      let obj
      try { obj = JSON.parse(text) } catch { throw new VoiceError('LLM 返回不是有效 JSON：' + text.slice(0, 200), 'LLM_BAD_RESPONSE') }
      if (obj?.error) throw new VoiceError('LLM 返回错误：' + extractErrorText(JSON.stringify(obj)), 'LLM_STREAM')
      const choice = obj?.choices?.[0]
      const d = contentToText(choice?.message?.content ?? choice?.delta?.content ?? obj?.output_text ?? obj?.text)
      if (d) await emit(d)
    }

    if (!full.trim()) throw new VoiceError('LLM 返回了空内容', 'LLM_EMPTY')
    return full
  } catch (e) {
    if (signal?.aborted || extAborted) { const err = new Error('已取消'); err.name = 'AbortError'; throw err }
    if (timeoutHit) throw new VoiceError(`LLM 请求超时（${Math.round(tmo / 1000)} 秒）`, 'LLM_TIMEOUT')
    if (e instanceof VoiceError) throw e
    throw new VoiceError(`LLM 调用失败：${readableError(e)}`, 'LLM_ERROR')
  } finally {
    if (timer) clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternal)
  }
}
