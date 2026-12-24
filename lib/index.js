// dsh-voice-panel · 宿主半边
// 给设置页里的「哥伦比娅语音」页签提供同源 HTTP API：
//   GET  /api/dsh-voice-panel/status            服务状态 / 配置摘要（不含密钥）/ 日志末尾 / 配对信息
//   GET  /api/dsh-voice-panel/config            脱敏后的云端接口配置
//   POST /api/dsh-voice-panel/config            保存 LLM/ASR/TTS 配置（字段校验；apiKey 留空不改）
//   POST /api/dsh-voice-panel/start             启动/重启语音服务（弹出可见的 cmd 启动控制台）
//   POST /api/dsh-voice-panel/stop              停止本项目服务（只由 stop-all.ps1 校验命令行后停止）
//   POST /api/dsh-voice-panel/pairing/regenerate 重新生成配对二维码和链接
//   POST /api/dsh-voice-panel/voice/upload      上传参考音频到 TTS 平台克隆音色，并写回 tts.voice
//   GET  /api/dsh-voice-panel/qr.png            返回配对二维码 PNG
//
// 只操作 F:\dsh\voice 这个独立服务，不碰 DSH 会话、不改框架、不写 profile。
// 所有资源都用 ctx.effect 注册；插件热重载 / 卸载时路由自动摘除，没有计时器、没有全局改动。

import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import { startVoiceSessionBridge } from './session-bridge.js'

export const name = 'dsh-voice-panel'
export const inject = ['webServer']

const API = '/api/dsh-voice-panel'
const ROOT = process.env.DSH_VOICE_ROOT || 'F:\\dsh\\voice'
const DATA_DIR = join(ROOT, 'data')
const CONFIG_PATH = join(DATA_DIR, 'config.json')
const PERSONA_PATH = join(DATA_DIR, 'persona.md')
const PAIR_TXT = join(DATA_DIR, 'pairing.txt')
const PAIR_PNG = join(DATA_DIR, 'pairing.png')
const LOGS_DIR = join(ROOT, 'logs')
const RUNTIME = (() => { const local = join(ROOT, 'runtime', 'node.exe'); return existsSync(local) ? local : process.execPath })()
const PAIR_SCRIPT = join(ROOT, 'scripts', 'pair.mjs')
const STOP_PS = join(ROOT, 'scripts', 'stop-all.ps1')
const START_BAT = join(ROOT, 'scripts', 'start-voice.bat')
const CONSOLE_PID = join(LOGS_DIR, 'console.pid')
const TTS_FORMATS = ['mp3', 'wav', 'opus', 'pcm', 'flac', 'aac']

let lastLaunchAt = 0

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function readJsonFile(path) {
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')), error: '' }
  } catch (e) {
    return { value: null, error: e?.message || String(e) }
  }
}

function readTail(path, max = 1500) {
  try {
    const s = readFileSync(path, 'utf8')
    return s.length > max ? s.slice(-max) : s
  } catch {
    return ''
  }
}

function fileVersion(path) {
  try { return Math.round(statSync(path).mtimeMs) } catch { return 0 }
}

function publicBase(cfg) {
  const s = String(cfg?.server?.publicUrl || '').trim().replace(/\/+$/, '')
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return s
  } catch {
    return ''
  }
}

function maskedConfig(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {}
  const llm = c.llm && typeof c.llm === 'object' ? c.llm : {}
  const asr = c.asr && typeof c.asr === 'object' ? c.asr : {}
  const tts = c.tts && typeof c.tts === 'object' ? c.tts : {}
  const base = (x) => ({ baseUrl: String(x.baseUrl || ''), model: String(x.model || '') })
  return {
    name: String(c.persona?.name || '哥伦比娅'),
    llm: { ...base(llm), hasKey: !!llm.apiKey, ready: !!(llm.baseUrl && llm.model) },
    asr: { ...base(asr), hasKey: !!asr.apiKey, ready: !!(asr.baseUrl && asr.model) },
    tts: {
      ...base(tts),
      voice: String(tts.voice || ''),
      format: String(tts.format || 'mp3'),
      speed: Number.isFinite(Number(tts.speed)) && Number(tts.speed) > 0 ? Number(tts.speed) : 1,
      hasKey: !!tts.apiKey,
      ready: !!(tts.baseUrl && tts.model && tts.voice),
    },
  }
}

/** 发一个 GET 探活；只认 200，总超时严格封顶，不抛错。 */
function probe(url, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let done = false
    let req = null
    const timer = setTimeout(() => finish(false), timeoutMs)
    function finish(ok) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (req) { try { req.destroy() } catch {} }
      resolve(!!ok)
    }
    let u
    try { u = new URL(url) } catch { return finish(false) }
    const mod = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null
    if (!mod) return finish(false)
    try {
      req = mod.get(u, { headers: { 'user-agent': 'dsh-voice-panel/0.1' } }, (res) => {
        try { res.resume() } catch {}
        finish(res.statusCode === 200)
      })
      req.on('timeout', () => finish(false))
      req.on('error', () => finish(false))
    } catch {
      finish(false)
    }
  })
}

function buildLogTail() {
  const parts = []
  const push = (label, file, max) => {
    const t = readTail(join(LOGS_DIR, file), max).trim()
    if (t) parts.push(`--- ${label} ---\n${t}`)
  }
  push('server.out.log', 'server.out.log', 700)
  push('server.err.log', 'server.err.log', 900)
  push('tunnel.err.log', 'tunnel.err.log', 700)
  const all = parts.join('\n')
  return all.length > 3600 ? all.slice(-3600) : all
}

function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isFinite(n) || n <= 0) return false
  try { process.kill(n, 0); return true } catch { return false }
}

function consoleStatus() {
  const r = readJsonFile(CONSOLE_PID)
  const v = r.value
  if (!v || typeof v !== 'object') return { alive: false, pid: 0, startedAt: 0 }
  const pid = Number(v.pid) || 0
  return { alive: pidAlive(pid), pid, startedAt: Number(v.startedAt) || 0 }
}

function pairingInfo() {
  let url = ''
  try { url = readFileSync(PAIR_TXT, 'utf8').trim() } catch {}
  return { url, qrVersion: fileVersion(PAIR_PNG) }
}

function sessionBindingInfo() {
  try {
    const b = readJsonFile(join(DATA_DIR, 'bridge.json')).value
    if (b && b.enabled === true && typeof b.sessionId === 'string' && b.sessionId.trim()) {
      return {
        enabled: true,
        sessionId: b.sessionId.trim(),
        title: String(b.title || '哥伦比娅 · 语音'),
        workspaceTitle: String(b.workspaceTitle || '哥伦比娅语音'),
        updatedAt: String(b.updatedAt || ''),
      }
    }
  } catch {}
  return { enabled: false, sessionId: '', title: '', workspaceTitle: '', updatedAt: '' }
}

async function getStatus() {
  const cfgRes = readJsonFile(CONFIG_PATH)
  const cfg = cfgRes.value || {}
  const port = Number(cfg?.server?.port) || 8787
  const localUrl = `http://127.0.0.1:${port}/api/health`
  const pub = publicBase(cfg)
  const [localOk, publicOk] = await Promise.all([
    probe(localUrl, 1500),
    pub ? probe(pub + '/api/health', 3200) : Promise.resolve(false),
  ])
  const cs = consoleStatus()
  const running = localOk && publicOk
  return {
    ok: true,
    now: Date.now(),
    paths: { root: ROOT, config: CONFIG_PATH, persona: PERSONA_PATH, qr: PAIR_PNG, logs: LOGS_DIR },
    publicUrl: pub,
    localUrl: `http://127.0.0.1:${port}`,
    service: {
      local: localOk,
      public: publicOk,
      console: cs.alive,
      consolePid: cs.pid,
      running,
      partial: !running && (localOk || publicOk || cs.alive),
      launching: Date.now() - lastLaunchAt < 12000,
    },
    config: maskedConfig(cfg),
    configError: cfgRes.error && existsSync(CONFIG_PATH) ? ('config.json 无法解析：' + cfgRes.error) : (existsSync(CONFIG_PATH) ? '' : 'config.json 不存在'),
    pairing: pairingInfo(),
    sessionBinding: sessionBindingInfo(),
    logTail: buildLogTail(),
  }
}

function readBody(req, limit = 32768) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new HttpError(413, '请求体过大'))
        try { req.destroy() } catch {}
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', (e) => reject(e))
  })
}

function sendJson(res, status, body) {
  try {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(body))
  } catch {}
}

function cleanString(v, label, max) {
  if (typeof v !== 'string') throw new HttpError(400, `${label} 必须是字符串`)
  const s = v.trim()
  if (s.length > max) throw new HttpError(400, `${label} 太长了（最多 ${max} 个字符）`)
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new HttpError(400, `${label} 含有不允许的控制字符`)
  return s
}

function cleanBaseUrl(v, label) {
  const s = cleanString(v ?? '', label, 500).replace(/\/+$/, '')
  if (!s) return ''
  let u
  try { u = new URL(s) } catch { throw new HttpError(400, `${label} 不是有效的地址`) }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, `${label} 必须以 http:// 或 https:// 开头`)
  return s
}

function writeConfigAtomically(next) {
  try {
    if (existsSync(CONFIG_PATH)) copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bak-panel')
  } catch {}
  const text = JSON.stringify(next, null, 2) + '\n'
  const tmp = CONFIG_PATH + '.tmp-' + process.pid
  try {
    writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
    try {
      renameSync(tmp, CONFIG_PATH)
    } catch {
      writeFileSync(CONFIG_PATH, text, 'utf8')
      try { unlinkSync(tmp) } catch {}
    }
  } catch (e) {
    try { unlinkSync(tmp) } catch {}
    throw e
  }
}

function applyConfigPatch(cur, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, '请求格式不对')
  const next = JSON.parse(JSON.stringify(cur && typeof cur === 'object' ? cur : {}))
  for (const key of ['llm', 'asr', 'tts']) {
    if (!(key in patch)) continue
    const p = patch[key]
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new HttpError(400, `${key} 配置格式不对`)
    const base = next[key] && typeof next[key] === 'object' ? next[key] : {}
    const out = { ...base }
    if ('baseUrl' in p) out.baseUrl = cleanBaseUrl(p.baseUrl, `${key}.baseUrl`)
    if ('model' in p) out.model = cleanString(p.model ?? '', `${key}.model`, 200)
    if ('apiKey' in p && typeof p.apiKey === 'string' && p.apiKey.trim() !== '') {
      // 留空 = 不改已有 key；绝不把 key 回传给浏览器
      out.apiKey = cleanString(p.apiKey, `${key}.apiKey`, 4096)
    }
    if (key === 'tts') {
      if ('voice' in p) out.voice = cleanString(p.voice ?? '', 'tts.voice', 200)
      if ('format' in p) {
        const f = cleanString(p.format ?? 'mp3', 'tts.format', 16).toLowerCase()
        if (!TTS_FORMATS.includes(f)) throw new HttpError(400, 'tts.format 只能是 ' + TTS_FORMATS.join(' / '))
        out.format = f
      }
      if ('speed' in p) {
        const n = Number(p.speed)
        if (!Number.isFinite(n) || n < 0.25 || n > 4) throw new HttpError(400, 'tts.speed 必须是 0.25 到 4 之间的数字（1 为原速）')
        out.speed = Math.round(n * 100) / 100
      }
    }
    next[key] = out
  }
  return next
}

function runCommand(file, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timer = null
    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    let child
    try {
      child = spawn(file, args, { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      return done({ ok: false, code: -1, stdout: '', stderr: e?.message || String(e) })
    }
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      done({ ok: false, code: -1, stdout, stderr: stderr + '\n超时' })
    }, timeoutMs)
    child.stdout.on('data', (d) => { stdout += String(d); if (stdout.length > 20000) stdout = stdout.slice(-20000) })
    child.stderr.on('data', (d) => { stderr += String(d); if (stderr.length > 20000) stderr = stderr.slice(-20000) })
    child.on('error', (e) => done({ ok: false, code: -1, stdout, stderr: stderr + '\n' + (e?.message || String(e)) }))
    child.on('close', (code) => done({ ok: code === 0, code, stdout, stderr }))
  })
}

// ── 模型列表发现（填完 Base URL / Key 后点「获取模型」）────────────────────
const MODEL_SUFFIXES = ['/chat/completions', '/audio/transcriptions', '/audio/speech', '/responses', '/models']

function normalizeApiBase(baseUrl) {
  let s = String(baseUrl || '').trim().replace(/\/+$/, '')
  let changed = true
  while (changed) {
    changed = false
    for (const suf of MODEL_SUFFIXES) {
      if (s.toLowerCase().endsWith(suf)) { s = s.slice(0, -suf.length).replace(/\/+$/, ''); changed = true }
    }
  }
  return s
}

function modelListCandidates(baseUrl) {
  const base = normalizeApiBase(baseUrl)
  const urls = [base + '/models']
  // OpenCode Go/Console 的 OpenAI 兼容 base 是 .../openai/v1，模型列表也支持 .../v1/models
  if (/\/openai\/v1$/i.test(base)) urls.push(base.replace(/\/openai\/v1$/i, '/v1') + '/models')
  return [...new Set(urls)]
}

function modelIdOf(item) {
  if (typeof item === 'string') return item.trim()
  if (item && typeof item === 'object') {
    const id = item.id ?? item.model ?? item.name
    if (typeof id === 'string') return id.trim()
  }
  return ''
}

function classifyModel(item, id) {
  const low = id.toLowerCase()
  const type = String(item && typeof item === 'object' ? (item.type || item.kind || '') : '').toLowerCase()
  if (type) {
    if (['embedding', 'embed', 'rerank', 'reranker'].includes(type)) return 'embedding'
    if (['transcription', 'transcribe', 'stt', 'asr'].includes(type)) return 'asr'
    if (['speech', 'tts', 'speech-synthesis'].includes(type)) return 'tts'
    if (['image', 'video', 'realtime', 'moderation', 'music', 'decision'].includes(type)) return 'other'
    if (['chat', 'text', 'reasoning', 'completion', 'multimodal', 'language'].includes(type)) return 'llm'
  }
  const mods = item && typeof item === 'object' && item.modalities && typeof item.modalities === 'object' ? item.modalities : null
  if (mods) {
    const out = Array.isArray(mods.output) ? mods.output.map((x) => String(x).toLowerCase()) : []
    const inp = Array.isArray(mods.input) ? mods.input.map((x) => String(x).toLowerCase()) : []
    if (out.some((x) => x.includes('audio')) && !out.some((x) => x.includes('text'))) {
      return inp.some((x) => x.includes('audio')) ? 'asr' : 'tts'
    }
    if (out.some((x) => x.startsWith('image/') || x.startsWith('video/'))) return 'other'
  }
  const isAsr = /(^|[/_-])(asr|stt|sensevoice|whisper|transcribe|transcription|paraformer|fun-asr)/i.test(low) || /sensevoice|whisper|transcrib|paraformer|fun-asr|qwen3-asr|xingchenasr/i.test(low)
  const isTts = /(^|[/_.:-])(tts|cosyvoice|moss-ttsd|fish-speech|speech-\d|speech_|sonic|kokoro|voxtral-tts|grok-voice-tts)/i.test(low) || /cosyvoice|moss-ttsd|fish-speech|text-to-speech/i.test(low)
  const isEmbedding = /embed|rerank|bge-|m3e|text-embedding/i.test(low)
  const isOther = /(^|[/_.:-])(image|images|video|videos|realtime|moderation|audio-preview|whisper-large|dall-e|sora|flux|kolors|seedream|seedance|music|live|omni|tts|asr|speech|transcribe|transcription)/i.test(low)
  if (isEmbedding) return 'embedding'
  if (isAsr) return 'asr'
  if (isTts) return 'tts'
  if (isOther) return 'other'
  return 'llm'
}

async function discoverModels({ provider, baseUrl, apiKey, extraHeaders }) {
  const candidates = modelListCandidates(baseUrl)
  const headers = { accept: 'application/json' }
  if (apiKey) headers.authorization = 'Bearer ' + apiKey
  if (provider === 'llm' && extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (/^[A-Za-z0-9-]+$/.test(k) && typeof v === 'string' && !/[\r\n]/.test(v) && v.length <= 1024) headers[k] = v
    }
  }
  let lastErr = ''
  let payload = null
  let usedUrl = ''
  for (const url of candidates) {
    let resp
    try {
      resp = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
    } catch (e) {
      lastErr = `连接失败：${e?.name === 'TimeoutError' ? '超时' : (e?.message || String(e))}`
      break
    }
    const text = await resp.text().catch(() => '')
    if (resp.ok) {
      try { payload = JSON.parse(text) } catch { lastErr = '模型列表返回的不是有效 JSON'; continue }
      usedUrl = url
      break
    }
    let detail = ''
    try {
      const j = JSON.parse(text)
      detail = j?.error?.message || j?.message || ''
    } catch { detail = text.slice(0, 160) }
    if (resp.status === 401 || resp.status === 403) lastErr = `鉴权失败（HTTP ${resp.status}）：请检查 API Key 是否正确、是否有权限（${String(detail).slice(0, 140)}）`
    else if (resp.status === 404) lastErr = `接口返回 404（${url}）`
    else lastErr = `获取模型列表失败（HTTP ${resp.status}）${detail ? '：' + String(detail).slice(0, 140) : ''}`
    if (resp.status !== 404) break
  }
  if (!payload) throw new HttpError(lastErr.includes('鉴权') ? 401 : 502, lastErr || '获取模型列表失败')
  const rawList = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : Array.isArray(payload?.data?.models) ? payload.data.models : null
  if (!rawList) throw new HttpError(502, '接口返回里没有找到模型列表（期望 data/models 数组）')
  const seen = new Set()
  const all = []
  for (const item of rawList) {
    const id = modelIdOf(item)
    if (!id || seen.has(id)) continue
    seen.add(id)
    all.push({ id, kind: classifyModel(item, id) })
  }
  if (!all.length) throw new HttpError(502, '接口返回的模型列表为空')
  let filtered = all.filter((m) => m.kind === provider)
  let warning = ''
  if (!filtered.length) {
    filtered = all.filter((m) => m.kind !== 'embedding' && m.kind !== 'other')
    if (!filtered.length) filtered = all
    warning = '没有从返回里筛出明显的 ' + provider.toUpperCase() + ' 模型，已列出全部可选模型，请按平台文档选择。'
  }
  const ids = filtered.map((m) => m.id)
  return { provider, endpoint: usedUrl, models: ids, count: ids.length, total: all.length, filtered: !warning, warning }
}

async function regeneratePairing() {
  if (!existsSync(RUNTIME)) throw new HttpError(500, '找不到独立 Node 运行时（可用 DSH_VOICE_ROOT 指定语音服务目录）')
  if (!existsSync(PAIR_SCRIPT)) throw new HttpError(500, '找不到 scripts\\pair.mjs')
  const r = await runCommand(RUNTIME, [PAIR_SCRIPT], 12000)
  if (!r.ok) throw new HttpError(500, '生成配对二维码失败：' + (r.stderr || r.stdout || '未知错误').trim().slice(-300))
  return pairingInfo()
}

/** 上传参考音频到云端 TTS 做音色克隆（当前按硅基流动 /v1/uploads/audio/voice 的 JSON/base64 形态实现）。 */
async function uploadVoiceClone(body) {
  const saved = readJsonFile(CONFIG_PATH).value || {}
  const tts = saved.tts && typeof saved.tts === 'object' ? saved.tts : {}
  if (!tts.baseUrl || !tts.model || !tts.apiKey) {
    throw new HttpError(400, '请先在设置页填好并保存 TTS 的 Base URL、模型和 API Key，再上传参考音频')
  }
  const customName = cleanString(body.customName ?? '', '音色名', 64)
  if (!customName) throw new HttpError(400, '请给克隆出来的音色起个名字')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(customName)) throw new HttpError(400, '音色名只能用英文字母、数字、下划线和短横线（最长 64 个字符，例如 columbina）；不能用中文、空格或其他符号')
  const text = cleanString(body.text ?? '', '参考音频文字稿', 2000)
  if (!text) throw new HttpError(400, '请填写参考音频里逐字对应的文字稿')
  const dataUrl = typeof body.audioDataUrl === 'string' ? body.audioDataUrl.trim() : ''
  if (!dataUrl.startsWith('data:audio/') || !dataUrl.includes(';base64,')) throw new HttpError(400, '请选择音频文件（mp3 / wav / m4a / flac / ogg / webm）')
  const comma = dataUrl.indexOf(',')
  const head = dataUrl.slice(0, comma)
  const b64 = dataUrl.slice(comma + 1)
  const mime = head.slice(5).split(';')[0].toLowerCase()
  const allowedMimes = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/flac', 'audio/x-flac', 'audio/ogg', 'audio/opus', 'audio/webm']
  if (!allowedMimes.includes(mime)) throw new HttpError(400, '不支持的音频格式：' + mime + '（支持 mp3 / wav / m4a / flac / ogg / webm）')
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new HttpError(400, '音频数据不是有效的 base64')
  const rawBytes = Buffer.from(b64.replace(/\s+/g, ''), 'base64')
  if (rawBytes.length < 512) throw new HttpError(400, '音频内容太小，换一段更长一点的录音')
  if (rawBytes.length > 10 * 1024 * 1024) throw new HttpError(413, '音频不能超过 10MB，请剪成 8–10 秒的片段')
  const base = normalizeApiBase(tts.baseUrl)
  const url = base + '/uploads/audio/voice'
  let resp
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + tts.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ model: tts.model, customName, text, audio: dataUrl }),
      signal: AbortSignal.timeout(60000),
    })
  } catch (e) {
    throw new HttpError(502, '上传克隆音色失败：' + (e?.name === 'TimeoutError' ? '超时（60 秒）' : (e?.message || String(e))))
  }
  const raw = await resp.text().catch(() => '')
  let j = null
  try { j = JSON.parse(raw) } catch {}
  if (!resp.ok) {
    let detail = j?.error?.message || j?.message || j?.data?.message || raw.replace(/\s+/g, ' ').slice(0, 300)
    const status = resp.status === 429 ? 429 : resp.status >= 400 && resp.status < 500 ? 400 : 502
    const hint = resp.status === 401 || resp.status === 403 ? '（请检查 TTS 的 API Key，以及账号是否已完成实名认证等平台要求）' : ''
    throw new HttpError(status, '硅基流动克隆音色失败（HTTP ' + resp.status + '）：' + String(detail || resp.statusText).slice(0, 400) + hint)
  }
  const uri = typeof j?.uri === 'string' ? j.uri.trim() : ''
  if (!uri) throw new HttpError(502, '克隆接口返回里没有 uri，无法确定音色 ID')
  const freshRes = readJsonFile(CONFIG_PATH)
  if (freshRes.error) throw new HttpError(500, '音色已克隆但读取 config.json 失败，未写入 voice：' + freshRes.error)
  const next = JSON.parse(JSON.stringify(freshRes.value || {}))
  next.tts = { ...(next.tts && typeof next.tts === 'object' ? next.tts : {}), voice: uri }
  writeConfigAtomically(next)
  return { ok: true, uri, saved: true, voice: uri, tts: maskedConfig(next).tts }
}

/** 弹出可见 cmd 窗口执行 start-voice.bat：前台运行服务，打印启动步骤与实时日志。 */
async function launchConsole() {
  if (Date.now() - lastLaunchAt < 1500) throw new HttpError(429, '启动请求太快了，请稍等一下再点')
  if (!existsSync(START_BAT)) throw new HttpError(500, '找不到启动脚本：' + START_BAT)
  if (!existsSync(RUNTIME)) throw new HttpError(500, '找不到独立 Node 运行时（可用 DSH_VOICE_ROOT 指定语音服务目录）')
  const cfgRes = readJsonFile(CONFIG_PATH)
  const port = Number(cfgRes.value?.server?.port) || 8787
  if (consoleStatus().alive) throw new HttpError(409, '服务已经在运行（有一个前台控制台窗口）。请先关闭那个 cmd 窗口，或点「停止服务」，再启动。')
  if (await probe(`http://127.0.0.1:${port}/api/health`, 1200)) {
    throw new HttpError(409, '本机语音服务已经在运行。请先点「停止服务」停掉残留进程，再启动。')
  }
  // 经 explorer 打开固定路径的 .cmd：和 SnowLuma 的 autostart 一样，会得到真实可见的控制台窗口，
  // 服务在该窗口前台运行；关闭窗口即停止服务（没有后台守护、没有开机自启）。
  let child
  try {
    child = spawn('explorer.exe', [START_BAT], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    child.unref()
  } catch (e) {
    throw new HttpError(500, '无法打开启动控制台：' + (e?.message || String(e)))
  }
  lastLaunchAt = Date.now()
  return { launchedAt: lastLaunchAt, script: START_BAT }
}

async function stopService() {
  if (!existsSync(STOP_PS)) throw new HttpError(500, '找不到 scripts\\stop-all.ps1')
  const r = await runCommand('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', STOP_PS], 20000)
  if (!r.ok) throw new HttpError(500, '停止服务失败：' + (r.stderr || r.stdout || '未知错误').trim().slice(-300))
  return true
}

function route(handler) {
  return async (req, res) => {
    try {
      await handler(req, res)
    } catch (e) {
      const status = Number(e?.status) >= 400 && Number(e?.status) < 600 ? Number(e.status) : 500
      sendJson(res, status, { ok: false, error: e?.message || String(e) })
    }
  }
}

export function apply(ctx) {
  const add = (path, handler) => {
    try {
      ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler: route(handler) }))
    } catch (e) {
      console.warn('[dsh-voice-panel] 注册路由失败 ' + path + '：' + (e?.message || String(e)))
    }
  }

  add(API + '/status', async (req, res) => {
    if (req.method !== 'GET') throw new HttpError(405, '只支持 GET')
    sendJson(res, 200, await getStatus())
  })

  add(API + '/config', async (req, res) => {
    if (req.method === 'GET') {
      const r = readJsonFile(CONFIG_PATH)
      if (r.error) throw new HttpError(500, existsSync(CONFIG_PATH) ? ('config.json 无法解析：' + r.error) : 'config.json 不存在')
      sendJson(res, 200, { ok: true, config: maskedConfig(r.value), file: CONFIG_PATH })
      return
    }
    if (req.method === 'POST') {
      const raw = await readBody(req)
      let patch
      try { patch = JSON.parse(raw || '{}') } catch { throw new HttpError(400, '请求不是有效 JSON') }
      const curRes = readJsonFile(CONFIG_PATH)
      if (curRes.error) throw new HttpError(500, existsSync(CONFIG_PATH) ? ('config.json 当前无法解析，先修复再保存：' + curRes.error) : 'config.json 不存在')
      const next = applyConfigPatch(curRes.value, patch)
      writeConfigAtomically(next)
      sendJson(res, 200, { ok: true, config: maskedConfig(next), message: '已保存；下一轮对话/语音自动生效' })
      return
    }
    throw new HttpError(405, '只支持 GET / POST')
  })

  add(API + '/start', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, '只支持 POST')
    // 不读 body（旧客户端可能还带 restart 字段，忽略即可）
    const r = await launchConsole()
    sendJson(res, 200, { ok: true, ...r })
  })

  add(API + '/stop', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, '只支持 POST')
    await stopService()
    sendJson(res, 200, { ok: true, stopped: true, message: '服务已停止（只停了本项目的前台服务 / 本机服务 / SSH 隧道）' })
  })

  add(API + '/pairing/regenerate', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, '只支持 POST')
    const pairing = await regeneratePairing()
    if (!pairing.url) throw new HttpError(500, '二维码已生成但读不到配对链接')
    sendJson(res, 200, { ok: true, pairing })
  })

  add(API + '/models', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, '只支持 POST')
    let body = {}
    try {
      const raw = await readBody(req)
      body = raw ? JSON.parse(raw) : {}
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw new HttpError(400, '请求不是有效 JSON')
    }
    const provider = String(body.provider || '').toLowerCase()
    if (!['llm', 'asr', 'tts'].includes(provider)) throw new HttpError(400, 'provider 只能是 llm / asr / tts')
    const baseUrl = cleanBaseUrl(body.baseUrl, provider + '.baseUrl')
    if (!baseUrl) throw new HttpError(400, '请先填 ' + provider.toUpperCase() + ' 的 Base URL')
    let typedKey = ''
    if ('apiKey' in body && typeof body.apiKey === 'string' && body.apiKey.trim() !== '') typedKey = cleanString(body.apiKey, provider + '.apiKey', 4096)
    const saved = readJsonFile(CONFIG_PATH).value || {}
    const key = typedKey || (typeof saved?.[provider]?.apiKey === 'string' ? saved[provider].apiKey.trim() : '')
    if (!key) throw new HttpError(400, '请先填 ' + provider.toUpperCase() + ' 的 API Key（或先保存已存的 Key）')
    const extraHeaders = provider === 'llm' && saved?.llm?.extraHeaders ? saved.llm.extraHeaders : null
    let result
    try {
      result = await discoverModels({ provider, baseUrl, apiKey: key, extraHeaders })
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw new HttpError(502, '获取模型列表失败：' + (e?.message || String(e)))
    }
    sendJson(res, 200, { ok: true, ...result })
  })

  add(API + '/voice/upload', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, '只支持 POST')
    let body = {}
    try {
      const raw = await readBody(req, 16 * 1024 * 1024)
      body = raw ? JSON.parse(raw) : {}
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw new HttpError(400, '请求不是有效 JSON')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '请求格式不对')
    const result = await uploadVoiceClone(body)
    sendJson(res, 200, result)
  })

  add(API + '/qr.png', async (req, res) => {
    if (req.method !== 'GET') throw new HttpError(405, '只支持 GET')
    if (!existsSync(PAIR_PNG)) await regeneratePairing()
    if (!existsSync(PAIR_PNG)) throw new HttpError(404, '还没有配对二维码')
    const buf = readFileSync(PAIR_PNG)
    res.statusCode = 200
    res.setHeader('content-type', 'image/png')
    res.setHeader('cache-control', 'no-store, max-age=0')
    res.setHeader('content-length', String(buf.length))
    res.end(buf)
  })

  // 语音服务 ↔ DSH 专用会话的桥。资源都挂在插件 ctx 上，热重载/卸载时自动收掉。
  try {
    ctx.effect(() => {
      const bridge = startVoiceSessionBridge(ctx)
      return () => { try { bridge.stop() } catch {} }
    })
  } catch (e) {
    console.warn('[dsh-voice-panel] 启动 DSH 会话桥失败：' + (e?.message || String(e)))
  }
}
