// 参考音频克隆音色：代理到云端 TTS 平台的 /uploads/audio/voice（硅基流动兼容形态）。
// 成功后把返回的 voice uri 原子写回 data/config.json 的 tts.voice，下一句 TTS 自动生效。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { getConfig, CONFIG_PATH } from './config.mjs'

const ALLOWED_MIMES = new Set([
  'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave',
  'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/flac', 'audio/x-flac',
  'audio/ogg', 'audio/opus', 'audio/webm',
])
const MAX_AUDIO_BYTES = 10 * 1024 * 1024
const MAX_BODY_CHARS = 15 * 1024 * 1024

function cloneError(status, message) {
  const e = new Error(message)
  e.status = status
  return e
}

function cleanText(v, label, max) {
  const s = String(v ?? '').trim()
  if (s.length > max) throw cloneError(400, label + '太长（最多 ' + max + ' 字）')
  return s
}

function normalizeApiBase(raw) {
  let s = String(raw || '').trim().replace(/\/+$/, '')
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s
  return s
}

function writeConfigAtomic(next) {
  const tmp = CONFIG_PATH + '.tmp-' + process.pid + '-' + Date.now()
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  renameSync(tmp, CONFIG_PATH)
}

/**
 * @param {{customName?:string,text?:string,audioDataUrl?:string}} body
 * @param {{fetchImpl?:typeof fetch}} opts 测试可注入 fetch
 */
export async function uploadVoiceClone(body, opts = {}) {
  const saved = getConfig()
  const tts = saved.tts || {}
  if (!tts.baseUrl || !tts.model || !tts.apiKey) {
    throw cloneError(400, '云端 TTS 还未配置完整（需要 Base URL、模型和 API Key）')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw cloneError(400, '请求格式不对')
  const customName = cleanText(body.customName, '音色名', 64)
  if (!customName) throw cloneError(400, '请填写音色名称')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(customName)) {
    throw cloneError(400, '音色名称只能用英文字母、数字、下划线和短横线')
  }
  const text = cleanText(body.text, '参考音频文字稿', 2000)
  if (!text) throw cloneError(400, '请填写参考音频里逐字对应的文字稿')
  const dataUrl = typeof body.audioDataUrl === 'string' ? body.audioDataUrl.trim() : ''
  if (dataUrl.length > MAX_BODY_CHARS) throw cloneError(413, '音频不能超过 10MB')
  if (!dataUrl.startsWith('data:audio/') || !dataUrl.includes(';base64,')) {
    throw cloneError(400, '请选择音频文件（mp3 / wav / m4a / flac / ogg / webm）')
  }
  const comma = dataUrl.indexOf(',')
  const head = dataUrl.slice(0, comma)
  const b64 = dataUrl.slice(comma + 1)
  const mime = head.slice(5).split(';')[0].toLowerCase()
  if (!ALLOWED_MIMES.has(mime)) {
    throw cloneError(400, '不支持的音频格式：' + mime)
  }
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw cloneError(400, '音频数据不是有效的 base64')
  const rawBytes = Buffer.from(b64.replace(/\s+/g, ''), 'base64')
  if (rawBytes.length < 512) throw cloneError(400, '音频内容太小')
  if (rawBytes.length > MAX_AUDIO_BYTES) throw cloneError(413, '音频不能超过 10MB')

  const base = normalizeApiBase(tts.baseUrl)
  const url = base + '/uploads/audio/voice'
  const fetchImpl = opts.fetchImpl || fetch
  let resp
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + tts.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ model: tts.model, customName, text, audio: dataUrl }),
      signal: AbortSignal.timeout(60000),
    })
  } catch (e) {
    throw cloneError(502, '上传克隆音色失败：' + (e?.name === 'TimeoutError' ? '超时（60 秒）' : (e?.message || String(e))))
  }
  const raw = await resp.text().catch(() => '')
  let j = null
  try { j = JSON.parse(raw) } catch {}
  if (!resp.ok) {
    const detail = j?.error?.message || j?.message || j?.data?.message || raw.replace(/\s+/g, ' ').slice(0, 300)
    const status = resp.status === 429 ? 429 : resp.status >= 400 && resp.status < 500 ? 400 : 502
    const hint = resp.status === 401 || resp.status === 403 ? '（请检查 TTS API Key 以及平台账号权限）' : ''
    throw cloneError(status, '克隆音色失败（HTTP ' + resp.status + '）：' + String(detail || resp.statusText || '').slice(0, 400) + hint)
  }
  const uri = typeof j?.uri === 'string' ? j.uri.trim() : ''
  if (!uri) throw cloneError(502, '克隆接口没有返回音色 ID')
  let fresh
  try {
    fresh = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')) : {}
  } catch {
    throw cloneError(500, '音色已克隆但读取 config.json 失败，未写入 voice')
  }
  if (!fresh || typeof fresh !== 'object' || Array.isArray(fresh)) fresh = {}
  fresh.tts = { ...(fresh.tts && typeof fresh.tts === 'object' ? fresh.tts : {}), voice: uri }
  try {
    writeConfigAtomic(fresh)
  } catch (e) {
    throw cloneError(500, '音色已克隆但保存配置失败：' + (e?.message || String(e)))
  }
  return { ok: true, saved: true, voice: uri, uri }
}
