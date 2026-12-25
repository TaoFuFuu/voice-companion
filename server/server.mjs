// 哥伦比娅 · 远程语音连线服务
// 本地/云端网关：手机 PWA ↔ WebSocket ↔ 云端 LLM / ASR / TTS。
// 独立运行，不改 DSH profile；数据都在 F:\dsh\voice\data。
import http from 'node:http'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { getConfig, publicConfig, DATA_DIR, PUBLIC_DIR } from './lib/config.mjs'
import { HistoryStore } from './lib/store.mjs'
import { streamChat, readableError, VoiceError } from './lib/llm.mjs'
import { transcribe } from './lib/asr.mjs'
import { synthesizeSpeech } from './lib/tts.mjs'
import { EnergyVad, pcm16ToWav, pcm16Rms } from './lib/vad.mjs'
import { buildSystemPrompt, augmentUserText } from './lib/persona.mjs'
import { bridge, readBinding } from './lib/session-bridge.mjs'
import { getEffectiveStrategies, readStoredSettings, mergeSettingsPatch, writeStoredSettings, settingsPayload } from './lib/app-settings.mjs'
import { uploadVoiceClone } from './lib/voice-clone.mjs'

const LOG_DIR = join(DATA_DIR, '..', 'logs')
try { if (!existsSync(LOG_DIR)) mkdirSync(LOG_DIR, { recursive: true }) } catch {}

const wsDebugEnabled = process.env.VOICE_DEBUG === '1'
function wsDebug(...args) {
  if (!wsDebugEnabled) return
  try { appendFileSync(join(LOG_DIR, 'ws-debug.log'), `[${new Date().toISOString()}] ${args.join(' ')}\n`) } catch {}
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ` + args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  console.log(line)
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
}

const STATIC_ALLOW = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/style.css', 'style.css'],
  ['/manifest.webmanifest', 'manifest.webmanifest'],
  ['/sw.js', 'sw.js'],
  ['/icon-192.png', 'icon-192.png'],
  ['/icon-512.png', 'icon-512.png'],
  ['/favicon.svg', 'favicon.svg'],
  ['/voice-companion-android.apk', 'voice-companion-android.apk'],
])

const store = new HistoryStore(DATA_DIR, { maxStored: getConfig().limits.maxHistoryStored || 600 })
const httpChatJobs = new Map()
let appUpdateCache = null
function cmpVer(a, b) {
  try {
    const pa = String(a || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0)
    const pb = String(b || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0)
      if (d) return d > 0 ? 1 : -1
    }
  } catch {}
  return 0
}

function tokenEq(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''))
  if (!x.length || x.length !== y.length) return false
  return timingSafeEqual(x, y)
}

function bearer(req) {
  const h = String(req.headers.authorization || '')
  const m = h.match(/^Bearer\s+(.+)$/i)
  return m ? m[1].trim() : ''
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  return fwd || req.socket?.remoteAddress || ''
}

const authFailMap = new Map()
function authBlocked(ip) {
  const c = getConfig()
  const rec = authFailMap.get(ip)
  if (!rec) return false
  if (Date.now() > rec.until) { authFailMap.delete(ip); return false }
  return rec.count >= (c.limits.authFailMax || 20)
}
function recordAuthFail(ip) {
  const c = getConfig()
  const now = Date.now()
  const rec = authFailMap.get(ip)
  if (!rec || now > rec.until) authFailMap.set(ip, { count: 1, until: now + (c.limits.authFailWindowMs || 60000) })
  else rec.count++
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function readJsonBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        const e = new Error('body too large')
        e.status = 413
        reject(e)
        try { req.destroy() } catch {}
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        const e = new Error('bad json')
        e.status = 400
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function checkHttpAuth(req, u) {
  const c = getConfig()
  const t = bearer(req) || u.searchParams.get('token') || u.searchParams.get('t') || ''
  return tokenEq(t, c.access.token)
}

function serveStatic(req, res, pathname) {
  const rel = STATIC_ALLOW.get(pathname)
  if (!rel) return false
  const file = join(PUBLIC_DIR, rel)
  if (!file.startsWith(PUBLIC_DIR + sep) || !existsSync(file)) return false
  const data = readFileSync(file)
  const et = MIME[extname(file).toLowerCase()] || 'application/octet-stream'
  res.writeHead(200, {
    'content-type': et,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'microphone=(self)',
    'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; worker-src 'self' blob:",
  })
  res.end(req.method === 'HEAD' ? undefined : data)
  return true
}

const server = http.createServer(async (req, res) => {
  let u
  try { u = new URL(req.url || '/', 'http://localhost') } catch { return sendJson(res, 400, { ok: false, error: 'bad request' }) }
  const pathname = u.pathname
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (serveStatic(req, res, pathname)) return
  }
  // 本地 DSH 会话桥（只给本机 dsh-voice-panel 插件用；Authorization: Bearer access.token）
  if (pathname === '/internal/bridge/next' || pathname === '/internal/bridge/event') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    const c0 = getConfig()
    if (!tokenEq(bearer(req), c0.access.token)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    let body
    try {
      body = await readJsonBody(req, pathname === '/internal/bridge/next' ? 4096 : 262144)
    } catch (e) {
      return sendJson(res, Number(e?.status) || 400, { ok: false, error: e?.message || 'bad request' })
    }
    if (pathname === '/internal/bridge/next') {
      const waitMs = Math.max(0, Math.min(20000, Number(body?.waitMs) || 0))
      let out
      try { out = await bridge.next(waitMs, req) } catch { out = { ok: true, request: null } }
      if (!res.writableEnded) sendJson(res, 200, out)
    } else {
      let handled = false
      try { handled = bridge.event(body) } catch {}
      if (!res.writableEnded) sendJson(res, 200, { ok: true, handled })
    }
    return
  }
  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'columbina-voice', now: new Date().toISOString() })
  }
  const c = getConfig()
  if (pathname === '/api/app/version') {
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    const now = Date.now()
    if (!appUpdateCache || now - appUpdateCache.at > 5 * 60 * 1000) {
      let data = null
      try {
        const r = await fetch('https://api.github.com/repos/TaoFuFuu/voice-companion/releases/latest', {
          headers: { 'User-Agent': 'voice-companion', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(8000),
        })
        if (r.ok) {
          const j = await r.json()
          const tag = String(j.tag_name || '').replace(/^v/i, '')
          const asset = (j.assets || []).find((a) => a.name === 'voice-companion-android.apk')
          const pub = String(c.server.publicUrl || '').replace(/\/+$/, '')
          if (tag) data = {
            latestVersion: tag,
            releaseUrl: j.html_url || '',
            publishedAt: j.published_at || '',
            notes: String(j.body || '').slice(0, 2000),
            apkUrl: pub ? pub + '/voice-companion-android.apk' : (asset?.browser_download_url || ''),
          }
        }
      } catch {}
      if (!data) {
        try {
          const f = join(DATA_DIR, 'app-update.json')
          if (existsSync(f)) data = JSON.parse(readFileSync(f, 'utf8'))
        } catch {}
      } else {
        try {
          const f = join(DATA_DIR, 'app-update.json')
          if (existsSync(f)) {
            const local = JSON.parse(readFileSync(f, 'utf8'))
            if (local?.latestVersion && cmpVer(local.latestVersion, data.latestVersion) > 0) {
              data = { ...data, ...local }
            }
          }
        } catch {}
      }
      if (data) appUpdateCache = { at: now, ...data }
    }
    if (!appUpdateCache) return sendJson(res, 200, { ok: false, error: '暂时无法检查更新' })
    return sendJson(res, 200, { ok: true, ...appUpdateCache })
  }
  if (pathname === '/api/status') {
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    return sendJson(res, 200, { ok: true, config: publicConfig(c), history: store.summary(), now: new Date().toISOString() })
  }
  if (pathname === '/api/history') {
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    return sendJson(res, 200, { ok: true, messages: store.messages(), summary: store.summary() })
  }
  if (pathname === '/api/chat') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    let body
    try { body = await readJsonBody(req, 8192) } catch (e) { return sendJson(res, Number(e?.status) || 400, { ok: false, error: '聊天请求格式不对' }) }
    const text = String(body?.text || '').trim().slice(0, 2000)
    if (!text) return sendJson(res, 400, { ok: false, error: '消息不能为空' })
    const id = String(body?.id || '').slice(0, 80) || randomUUID()
    // 同一 id 的重试复用同一个任务/结果，避免客户端网络重试造成重复消息或重复回复
    let job = httpChatJobs.get(id)
    if (!job) {
      job = (async () => {
        let resolveEnd
        const ended = new Promise((r) => { resolveEnd = r })
        const conn = {
          id: 'http-' + randomUUID(),
          ws: {
            readyState: 1,
            send: (raw) => {
              try {
                const m = JSON.parse(raw)
                if (m.type === 'assistant_delta') conn._deltas += String(m.delta || '')
                if (m.type === 'assistant_done') conn._reply = String(m.text || conn._deltas || '')
                if (m.type === 'error') { conn._error = String(m.message || '出错了'); resolveEnd() }
                if (m.type === 'reply_end') resolveEnd()
              } catch {}
            },
          },
          call: false, mode: 'info', turn: null, vad: null, asrBusy: false, pendingUtterances: [],
          muted: false, ptt: { active: false, chunks: [], bytes: 0 }, state: 'idle', lastLevelSent: 0, alive: true,
          _deltas: '', _reply: '', _error: '',
        }
        try {
          await startTextTurn(conn, { text, mode: 'info', turnId: id, speak: false })
          await Promise.race([ended, new Promise((r) => setTimeout(r, 5000))])
        } catch (e) {
          return { status: 502, body: { ok: false, error: friendlyError(e), id } }
        }
        if (conn._error) return { status: 502, body: { ok: false, error: conn._error, id } }
        return { status: 200, body: { ok: true, id, text: conn._reply || conn._deltas || '', speak: false } }
      })()
      httpChatJobs.set(id, job)
      setTimeout(() => httpChatJobs.delete(id), 5 * 60 * 1000).unref?.()
      if (httpChatJobs.size > 200) {
        const firstKey = httpChatJobs.keys().next().value
        if (firstKey && firstKey !== id) httpChatJobs.delete(firstKey)
      }
    }
    if (body?.async === true) {
      // 异步发送：立即返回，客户端通过拉取历史看到用户消息与后续回复，避免长回复期间一直“发送中”
      return sendJson(res, 200, { ok: true, id, accepted: true, speak: false })
    }
    const out = await job
    return sendJson(res, out.status, out.body)
  }
  if (pathname === '/api/settings') {
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    if (req.method === 'GET') return sendJson(res, 200, settingsPayload())
    if (req.method === 'POST') {
      let body
      try {
        body = await readJsonBody(req, 16384)
      } catch (e) {
        return sendJson(res, Number(e?.status) || 400, { ok: false, error: e?.message || '设置请求格式不对' })
      }
      try {
        const next = mergeSettingsPatch(readStoredSettings(), body)
        writeStoredSettings(next)
        return sendJson(res, 200, { ...settingsPayload(), saved: true, message: '已保存；从下一句语音开始生效' })
      } catch (e) {
        return sendJson(res, Number(e?.status) || 400, { ok: false, error: e?.message || String(e) })
      }
    }
    return sendJson(res, 405, { ok: false, error: 'method not allowed' })
  }
  if (pathname === '/api/voice/upload') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    let body
    try {
      body = await readJsonBody(req, 15 * 1024 * 1024)
    } catch (e) {
      const status = Number(e?.status) || 400
      return sendJson(res, status, { ok: false, error: status === 413 ? '音频不能超过 10MB' : '上传请求格式不对' })
    }
    try {
      const out = await uploadVoiceClone(body)
      return sendJson(res, 200, out)
    } catch (e) {
      return sendJson(res, Number(e?.status) || 502, { ok: false, error: e?.message || String(e) })
    }
  }
  if (pathname === '/api/voice') {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    const tts = c.tts || {}
    const voice = String(tts.voice || '')
    return sendJson(res, 200, {
      ok: true,
      configured: !!(tts.baseUrl && tts.model && voice),
      model: String(tts.model || ''),
      voice,
      cloned: voice.startsWith('speech:'),
      format: String(tts.format || 'mp3'),
    })
  }
  if (pathname === '/api/reset') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    if (!checkHttpAuth(req, u)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
    store.clear()
    for (const conn of conns) {
      if (conn.authed) send(conn, { type: 'history_reset' })
    }
    return sendJson(res, 200, { ok: true })
  }
  return sendJson(res, 404, { ok: false, error: 'not found' })
})

const wss = new WebSocketServer({ noServer: true, maxPayload: getConfig().limits.maxMessageBytes || 262144 })
const conns = new Set()
const hsByIp = new Map()

server.on('upgrade', (req, socket, head) => {
  let u
  try { u = new URL(req.url || '/', 'http://localhost') } catch { socket.destroy(); return }
  if (u.pathname !== '/ws') { socket.destroy(); return }
  wsDebug('upgrade ip=' + clientIp(req) + ' ua=' + String(req.headers['user-agent'] || '').slice(0, 40))
  const c = getConfig()
  const ip = clientIp(req)
  const now = Date.now()
  const arr = (hsByIp.get(ip) || []).filter((t) => now - t < 60000)
  if (arr.length >= 40) {
    try { socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n') } catch {}
    socket.destroy()
    return
  }
  arr.push(now)
  hsByIp.set(ip, arr)
  if (hsByIp.size > 2000) {
    for (const [k, v] of hsByIp) if (!v.length || now - v[v.length - 1] > 60000) hsByIp.delete(k)
  }
  const maxAuthed = c.limits.maxWsClients || 8
  const authedCount = [...conns].filter((x) => x.authed).length
  // 已鉴权连接封顶 maxWsClients；未鉴权/握手中的连接只允许少量暂存，防止占满槽位
  if (authedCount >= maxAuthed || conns.size >= maxAuthed + 24) {
    try { socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n') } catch {}
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
})

function send(conn, obj) {
  if (!conn || conn.ws.readyState !== 1) return false
  try { conn.ws.send(JSON.stringify(obj)); return true } catch { return false }
}

function setState(conn, state) {
  conn.state = state
  send(conn, { type: 'state', state })
}

/** 把流式文本切成适合逐句 TTS 的句子。 */
export function splitSentences(buffer, final = false) {
  let rest = String(buffer || '').replace(/\r/g, '')
  const sentences = []
  while (true) {
    rest = rest.replace(/^[\s]+/, '')
    if (!rest) break
    const m = rest.match(/[。！？!?…\n]+[”’」』）)\]]*|[.!?](?=\s|$)/)
    let cut = -1
    if (m && typeof m.index === 'number') cut = m.index + m[0].length
    if (cut < 0 && rest.length >= 36) {
      const limit = Math.min(rest.length - 1, 90)
      for (let i = Math.min(limit, 80); i >= 24; i--) {
        if ('，,；;：、'.includes(rest[i])) { cut = i + 1; break }
      }
      if (cut < 0 && rest.length > 180) {
        cut = 160
        const sp = rest.lastIndexOf(' ', 160)
        if (sp > 100) cut = sp + 1
      }
    }
    if (cut < 0) break
    const s = rest.slice(0, cut).trim()
    rest = rest.slice(cut)
    if (s) sentences.push(s)
  }
  if (final && rest.trim()) {
    sentences.push(rest.trim())
    rest = ''
  }
  return { sentences, rest }
}

function friendlyError(e) {
  if (e instanceof VoiceError) return e.message
  if (e?.name === 'AbortError') return '已取消'
  const msg = readableError(e)
  return msg || '出错了'
}

function abortTurn(conn, reason = 'interrupt') {
  const turn = conn.turn
  if (!turn) return false
  turn.aborted = true
  try { turn.controller.abort() } catch {}
  conn.turn = null
  send(conn, { type: 'interrupted', id: turn.id, reason })
  setState(conn, conn.call ? 'listening' : 'idle')
  return true
}

function strategySnapshot() {
  try { return getEffectiveStrategies() } catch {
    return {
      merge: { source: 'default', waitMs: 2000, maxWaitMs: 8000, maxCount: 6 },
      pool: { enabled: false, source: 'default', maxItems: 40, injectLimit: 20 },
    }
  }
}

function clearMergeTimer(conn) {
  if (conn && conn.mergeTimer) {
    try { clearTimeout(conn.mergeTimer) } catch {}
    conn.mergeTimer = null
  }
}

function resetCallStrategyState(conn) {
  clearMergeTimer(conn)
  conn.mergeItems = []
  conn.mergeStartedAt = 0
  conn.lastSpeechEndAt = 0
  conn.speechActive = false
  conn.bgPool = []
}

function pushBackgroundPool(conn, entry) {
  if (!Array.isArray(conn.bgPool)) conn.bgPool = []
  conn.bgPool.push(entry)
  const st = strategySnapshot().pool
  const cap = Math.max(1, Number(st.maxItems) || 40)
  while (conn.bgPool.length > cap) conn.bgPool.shift()
}

function flushBackgroundPool(conn) {
  if (!conn || !conn.call || conn.turn) return
  if (!Array.isArray(conn.bgPool) || !conn.bgPool.length) return
  if (conn.speechActive || conn.asrBusy || (conn.pendingUtterances && conn.pendingUtterances.length)) return
  if (Array.isArray(conn.mergeItems) && conn.mergeItems.length) return
  const st = strategySnapshot().pool
  const takeN = Math.max(1, st.enabled ? Math.min(Number(st.injectLimit) || 20, conn.bgPool.length) : Math.min(conn.bgPool.length, 20))
  const batch = conn.bgPool.splice(0, takeN)
  const text = batch.map((x) => String(x && x.text || '').trim()).filter(Boolean).join('\n').trim()
  if (!text) return
  const lastId = batch.length ? batch[batch.length - 1].id : undefined
  void startTextTurn(conn, { text, mode: 'call', turnId: lastId })
}

function flushMerge(conn) {
  clearMergeTimer(conn)
  if (!conn || !conn.call) return
  const items = Array.isArray(conn.mergeItems) ? conn.mergeItems.splice(0) : []
  conn.mergeItems = []
  conn.mergeStartedAt = 0
  conn.lastSpeechEndAt = 0
  const text = items.map((x) => String(x && x.text || '').trim()).filter(Boolean).join('\n').trim()
  if (!text) return
  const lastId = items.length ? items[items.length - 1].id : undefined
  const st = strategySnapshot()
  if (conn.turn || (Array.isArray(conn.bgPool) && conn.bgPool.length > 0 && st.pool.enabled)) {
    if (st.pool.enabled) {
      pushBackgroundPool(conn, { text, id: lastId })
      if (!conn.turn) setTimeout(() => { try { flushBackgroundPool(conn) } catch {} }, 0)
      return
    }
    if (conn.turn) abortTurn(conn, 'superseded')
  }
  void startTextTurn(conn, { text, mode: 'call', turnId: lastId })
}

function scheduleMergeFlush(conn) {
  if (!conn || !conn.call) return
  clearMergeTimer(conn)
  if (!Array.isArray(conn.mergeItems) || !conn.mergeItems.length) return
  if (conn.speechActive) return
  if (conn.asrBusy || (conn.pendingUtterances && conn.pendingUtterances.length)) return
  const st = strategySnapshot().merge
  const now = Date.now()
  const start = conn.mergeStartedAt || now
  const count = conn.mergeItems.length
  const lastEnd = Math.max(conn.lastSpeechEndAt || 0, start)
  const idleDue = lastEnd + st.waitMs
  const maxDue = start + st.maxWaitMs
  const due = Math.min(idleDue, maxDue)
  if (count >= st.maxCount || st.waitMs <= 0 || now >= due) {
    flushMerge(conn)
    return
  }
  const delay = Math.max(0, due - now)
  conn.mergeTimer = setTimeout(() => {
    conn.mergeTimer = null
    scheduleMergeFlush(conn)
  }, delay)
  try { conn.mergeTimer.unref?.() } catch {}
}

function onCallUtterance(conn, text, id) {
  if (!conn || !conn.call) return
  const clean = String(text || '').trim()
  if (!clean) return
  if (!Array.isArray(conn.mergeItems)) conn.mergeItems = []
  conn.mergeItems.push({ text: clean, id })
  if (!conn.mergeStartedAt) conn.mergeStartedAt = conn.lastSpeechEndAt || Date.now()
  scheduleMergeFlush(conn)
}

async function startTextTurn(conn, { text, mode = 'info', turnId, speak = true }) {
  const c = getConfig()
  const clean = String(text || '').trim()
  if (!clean) return
  const binding = readBinding()
  const useBridge = binding.enabled === true
  if (!useBridge && (!c.llm.baseUrl || !c.llm.model)) {
    send(conn, { type: 'error', scope: mode === 'call' ? 'call' : 'chat', message: 'LLM 还没配置：请在电脑端 data/config.json 填 llm.baseUrl 和 llm.model' })
    setState(conn, conn.call ? 'listening' : 'idle')
    return
  }
  // 新的一轮：旧的正在生成就先打断
  if (conn.turn) abortTurn(conn, 'superseded')
  const turn = {
    id: turnId || randomUUID(),
    mode,
    controller: new AbortController(),
    aborted: false,
    done: false,
    fullText: '',
    ttsQueue: Promise.resolve(),
    ttsSeq: 0,
    audioCount: 0,
  }
  conn.turn = turn
  setState(conn, 'thinking')
  send(conn, { type: 'status', config: publicConfig(c), state: conn.state, call: conn.call })

  try {
    const ttsOn = !!(c.tts.baseUrl && c.tts.model && c.tts.voice)
    if (mode === 'call' && !ttsOn) {
      send(conn, { type: 'notice', scope: 'call', message: 'TTS 还没配置，这次只能显示文字，念不出来' })
    }

    const enqueueSentence = (sentence) => {
      const s = String(sentence || '').trim()
      if (!s) return
      if (!speak || !ttsOn) return
      turn.ttsQueue = turn.ttsQueue.then(async () => {
        if (turn.aborted || turn.controller.signal.aborted || conn.turn !== turn) return
        try {
          const { audio, mime, attempts, truncated } = await synthesizeSpeech(c, s, { signal: turn.controller.signal, timeoutMs: c.tts.timeoutMs })
          if (turn.aborted || conn.turn !== turn) return
          if (truncated) log(`TTS 尾音仍被截断（已试 ${attempts} 次）: ${s.length} 字`)
          turn.ttsSeq++
          turn.audioCount++
          send(conn, { type: 'audio', id: turn.id, seq: turn.ttsSeq, text: s, mime, data: audio.toString('base64') })
        } catch (e) {
          if (turn.aborted || e?.name === 'AbortError' || conn.turn !== turn) return
          send(conn, { type: 'tts_error', id: turn.id, text: s, message: friendlyError(e) })
        }
      }).catch(() => {})
    }

    let buffer = ''
    const onDelta = (delta) => {
      if (turn.aborted || conn.turn !== turn) return
      const d = String(delta || '')
      if (!d) return
      turn.fullText += d
      send(conn, { type: 'assistant_delta', id: turn.id, delta: d })
      buffer += d
      const { sentences, rest } = splitSentences(buffer, false)
      buffer = rest
      for (const s of sentences) enqueueSentence(s)
    }

    let reply = ''
    if (useBridge) {
      if (turn.aborted || conn.turn !== turn || turn.controller.signal.aborted) return
      const userMsg = store.add('user', clean, { mode, via: 'dsh-session' })
      send(conn, { type: 'user_message', id: userMsg?.ts || turn.id, text: clean, mode })
      reply = await bridge.startTurn({
        id: turn.id,
        text: clean,
        mode,
        signal: turn.controller.signal,
        timeoutMs: c.dshBridgeTimeoutMs || 10 * 60 * 1000,
        onDelta,
      })
    } else {
      const [system, augmented] = await Promise.all([buildSystemPrompt(c), augmentUserText(c, clean)])
      if (turn.aborted || conn.turn !== turn || turn.controller.signal.aborted) return
      const history = store.recentForModel(c.llm.historyMessages || 24, c.llm.historyChars || 9000)
      const userMsg = store.add('user', clean, { mode })
      send(conn, { type: 'user_message', id: userMsg?.ts || turn.id, text: clean, mode })
      const messages = [
        { role: 'system', content: system },
        ...history,
        { role: 'user', content: augmented },
      ]
      reply = await streamChat(c, messages, {
        signal: turn.controller.signal,
        timeoutMs: c.llm.timeoutMs,
        onDelta,
      })
    }
    if (turn.aborted || conn.turn !== turn) return
    if (!turn.fullText && reply) {
      turn.fullText = reply
      send(conn, { type: 'assistant_delta', id: turn.id, delta: reply })
    }
    const tail = splitSentences(buffer, true)
    for (const s of tail.sentences) enqueueSentence(s)
    store.add('assistant', turn.fullText, { mode })
    send(conn, { type: 'assistant_done', id: turn.id, text: turn.fullText })
    await turn.ttsQueue
    if (turn.aborted || conn.turn !== turn) return
    turn.done = true
    conn.turn = null
    if (conn.vad) conn.vad.reset()
    send(conn, { type: 'reply_end', id: turn.id, audioCount: turn.audioCount })
    setState(conn, conn.call ? 'listening' : 'idle')
    if (conn.call) {
      setTimeout(() => { try { flushBackgroundPool(conn) } catch {} }, 0)
    }
  } catch (e) {
    if (turn.aborted || e?.name === 'AbortError' || conn.turn !== turn) return
    conn.turn = null
    if (conn.vad) conn.vad.reset()
    send(conn, { type: 'error', scope: mode === 'call' ? 'call' : 'chat', message: friendlyError(e) })
    setState(conn, conn.call ? 'listening' : 'idle')
  }
}

function queueUtterance(conn, pcm, extra = {}) {
  if (!conn.call) return
  if (!Array.isArray(conn.pendingUtterances)) conn.pendingUtterances = []
  conn.pendingUtterances.push({ pcm, extra })
  if (conn.pendingUtterances.length > 3) conn.pendingUtterances.shift()
  void pumpUtterances(conn)
}

async function pumpUtterances(conn) {
  if (!conn.call || conn.asrBusy) return
  const strat = strategySnapshot()
  if (conn.turn && !strat.pool.enabled) return
  const q = conn.pendingUtterances || []
  if (!q.length) return
  const item = q.shift()
  conn.asrBusy = true
  const c = getConfig()
  const id = randomUUID()
  try {
    if (!conn.turn) setState(conn, 'thinking')
    const wav = pcm16ToWav(item.pcm, c.call.sampleRate || 16000)
    wsDebug('asr_start conn=' + conn.id.slice(0, 8) + ' pcmBytes=' + item.pcm.length + ' durationMs=' + (item.extra?.durationMs || 0))
    const text = await transcribe(c, wav, { signal: undefined, filename: 'speech.wav' })
    if (!conn.call) return
    wsDebug('asr_done conn=' + conn.id.slice(0, 8) + ' text=' + JSON.stringify(String(text || '').slice(0, 80)))
    if (!text) {
      send(conn, { type: 'asr_final', id, text: '', mode: 'call', empty: true })
      if (!conn.turn) setState(conn, 'listening')
      return
    }
    send(conn, { type: 'asr_final', id, text, mode: 'call', durationMs: item.extra?.durationMs || 0 })
    onCallUtterance(conn, text, id)
  } catch (e) {
    wsDebug('asr_error conn=' + conn.id.slice(0, 8) + ' ' + (e?.message || e))
    if (e?.name !== 'AbortError' && conn.call) send(conn, { type: 'error', scope: 'call', message: friendlyError(e) })
    if (conn.call && !conn.turn) setState(conn, 'listening')
  } finally {
    conn.asrBusy = false
    if (conn.call) {
      scheduleMergeFlush(conn)
      flushBackgroundPool(conn)
      void pumpUtterances(conn)
    }
  }
}

function onBinary(conn, data) {
  if (!conn.authed) return
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const c = getConfig()
  if (conn.ptt.active) {
    if (conn.ptt.bytes + buf.length > 16 * 1024 * 1024) return
    conn.ptt.chunks.push(buf)
    conn.ptt.bytes += buf.length
    return
  }
  if (!conn.call || !conn.vad) return
  if (conn.muted) return
  const st = strategySnapshot()
  const bargeAllowed = c.call.bargeIn !== false && !st.pool.enabled
  if (conn.turn && c.call.bargeIn === false && !st.pool.enabled) return
  // 用于界面上的麦克风电平条（节流）
  const now = Date.now()
  if (now - conn.lastLevelSent > 180) {
    conn.lastLevelSent = now
    const level = Math.min(1, pcm16Rms(buf.slice(0, Math.min(buf.length, 6400))) * 9)
    send(conn, { type: 'mic_level', level })
  }
  const opts = conn.turn && bargeAllowed
    ? { threshold: c.call.bargeInThreshold || 0.045, startFrames: Math.max(3, Math.ceil((c.call.bargeInMs || 260) / 20)) }
    : {}
  const events = conn.vad.push(buf, opts)
  if (!conn._dbgRmsLast || now - conn._dbgRmsLast > 1000) {
    const maxR = Math.max(conn._dbgMaxRms || 0, pcm16Rms(buf))
    conn._dbgRmsLast = now
    conn._dbgMaxRms = 0
    wsDebug('rms conn=' + conn.id.slice(0, 8) + ' rms=' + pcm16Rms(buf).toFixed(4) + ' maxRms=' + maxR.toFixed(4) + ' raw=' + buf.subarray(0, 12).toString('hex') + ' vadState=' + conn.vad.state + ' speechFrames=' + conn.vad.speechFrames + ' silenceFrames=' + conn.vad.silenceFrames + ' turn=' + !!conn.turn)
  } else {
    conn._dbgMaxRms = Math.max(conn._dbgMaxRms || 0, pcm16Rms(buf))
  }
  for (const ev of events) {
    wsDebug('vad conn=' + conn.id.slice(0, 8) + ' event=' + ev.type + ' durationMs=' + (ev.durationMs || 0))
    if (ev.type === 'speech_start') {
      conn.speechActive = true
      clearMergeTimer(conn)
      send(conn, { type: 'vad', event: 'speech_start' })
      if (conn.turn && bargeAllowed) abortTurn(conn, 'barge-in')
    } else if (ev.type === 'speech_discard') {
      conn.speechActive = false
      send(conn, { type: 'vad', event: 'speech_discard' })
    } else if (ev.type === 'speech_end') {
      conn.speechActive = false
      conn.lastSpeechEndAt = Date.now()
      send(conn, { type: 'vad', event: 'speech_end', durationMs: ev.durationMs, cut: !!ev.cut })
      queueUtterance(conn, ev.pcm, { durationMs: ev.durationMs })
    }
  }
}

function startCall(conn) {
  const c = getConfig()
  conn.call = true
  conn.vad = new EnergyVad(c.call)
  conn.muted = false
  conn.asrBusy = false
  conn.pendingUtterances = []
  resetCallStrategyState(conn)
  conn.ptt = { active: false, chunks: [], bytes: 0 }
  send(conn, { type: 'call_started', config: publicConfig(c) })
  setState(conn, 'listening')
  if (!c.asr.baseUrl || !c.asr.model) send(conn, { type: 'notice', scope: 'call', message: 'ASR 还没配置：请填 asr.baseUrl 和 asr.model' })
  if (!c.tts.baseUrl || !c.tts.model || !c.tts.voice) send(conn, { type: 'notice', scope: 'call', message: 'TTS 还没配置：请填 tts.baseUrl、tts.model 和 tts.voice' })
}

function stopCall(conn) {
  conn.call = false
  conn.vad = null
  conn.asrBusy = false
  conn.pendingUtterances = []
  resetCallStrategyState(conn)
  conn.ptt = { active: false, chunks: [], bytes: 0 }
  if (conn.turn) abortTurn(conn, 'call-stop')
  send(conn, { type: 'call_stopped' })
  setState(conn, 'idle')
}

async function handlePttEnd(conn) {
  const ptt = conn.ptt
  conn.ptt = { active: false, chunks: [], bytes: 0 }
  if (!ptt.chunks.length) return send(conn, { type: 'ptt_text', id: randomUUID(), text: '', error: '没录到声音' })
  const c = getConfig()
  const id = randomUUID()
  try {
    if (ptt.bytes > 30 * 1024 * 1024) throw new Error('录音太长了')
    const wav = pcm16ToWav(Buffer.concat(ptt.chunks), c.call.sampleRate || 16000)
    const text = await transcribe(c, wav, { filename: 'ptt.wav' })
    send(conn, { type: 'ptt_text', id, text })
  } catch (e) {
    send(conn, { type: 'ptt_text', id, text: '', error: friendlyError(e) })
  }
}

wss.on('connection', (ws, req) => {
  const c = getConfig()
  const ip = clientIp(req)
  const conn = {
    id: randomUUID(),
    ws,
    ip,
    authed: false,
    mode: 'info',
    turn: null,
    vad: null,
    call: false,
    asrBusy: false,
    pendingUtterances: [],
    muted: false,
    ptt: { active: false, chunks: [], bytes: 0 },
    state: 'idle',
    lastLevelSent: 0,
    alive: true,
    authTimer: null,
  }
  conns.add(conn)
  wsDebug('open conn=' + conn.id.slice(0, 8) + ' ip=' + ip)
  ws.on('close', (code, reason) => { wsDebug('close conn=' + conn.id.slice(0, 8) + ' code=' + code + ' reason=' + String(reason || '') + ' authed=' + conn.authed + ' call=' + conn.call + ' binBytes=' + (conn._dbgBytes || 0)) })
  ws.on('error', (e) => { wsDebug('error conn=' + conn.id.slice(0, 8) + ' ' + (e.message || e)) })
  conn.authTimer = setTimeout(() => {
    if (!conn.authed) try { ws.close(4401, 'auth timeout') } catch {}
  }, Math.max(2000, Number(c.limits.authTimeoutMs) || 5000))

  ws.on('pong', () => { conn.alive = true })
  ws.on('message', async (data, isBinary) => {
    if (isBinary) {
      conn._dbgBytes = (conn._dbgBytes || 0) + data.length
      if (!conn._dbgLast || Date.now() - conn._dbgLast > 1000) {
        conn._dbgLast = Date.now()
        wsDebug('binary conn=' + conn.id.slice(0, 8) + ' bytes=' + data.length + ' total=' + conn._dbgBytes + ' authed=' + conn.authed + ' call=' + conn.call + ' callStarted=' + conn.callStarted)
      }
      return onBinary(conn, data)
    }
    let msg
    try { msg = JSON.parse(data.toString('utf8')) } catch { return }
    if (!msg || typeof msg !== 'object') return

    if (!conn.authed) {
      if (msg.type !== 'hello') { try { ws.close(4401, 'auth required') } catch {} ; return }
      if (authBlocked(ip)) { send(conn, { type: 'auth_error', message: '尝试次数过多，请稍后再试' }); try { ws.close(4429, 'too many attempts') } catch {} ; return }
      if (!tokenEq(msg.token || '', c.access.token)) {
        recordAuthFail(ip)
        send(conn, { type: 'auth_error', message: '配对码不对' })
        try { ws.close(4401, 'bad token') } catch {}
        return
      }
      const authedNow = [...conns].filter((x) => x !== conn && x.authed).length
      if (authedNow >= (c.limits.maxWsClients || 8)) {
        send(conn, { type: 'auth_error', message: '连接数已满，稍后再试' })
        try { ws.close(4429, 'too many clients') } catch {}
        return
      }
      clearTimeout(conn.authTimer)
      conn.authed = true
      conn.clientId = String(msg.clientId || '').slice(0, 80)
      conn.mode = msg.mode === 'call' ? 'call' : 'info'
      wsDebug('hello_ok conn=' + conn.id.slice(0, 8) + ' mode=' + conn.mode + ' clientId=' + conn.clientId)
      send(conn, {
        type: 'hello_ok',
        name: c.persona?.name || '哥伦比娅',
        config: publicConfig(c),
        sessionId: 'default',
        clientId: conn.id,
      })
      return
    }

    if (msg.type === 'debug_audio') { wsDebug('app_audio conn=' + conn.id.slice(0, 8) + ' rms=' + msg.rms + ' src=' + msg.src); return }
    if (msg.type === 'ping') return send(conn, { type: 'pong', t: msg.t || Date.now() })
    if (msg.type === 'mic_state') {
      if (!conn.call) return
      conn.muted = msg.muted === true
      if (conn.vad) conn.vad.reset()
      conn.speechActive = false
      send(conn, { type: 'mic_state', muted: conn.muted })
      return
    }
    if (msg.type === 'chat') {
      if (conn.call) return
      await startTextTurn(conn, { text: msg.text, mode: 'info', turnId: msg.id, speak: msg.speak !== false })
      return
    }
    if (msg.type === 'call_chat') {
      if (!conn.call) {
        send(conn, { type: 'error', scope: 'chat', message: '当前不在通话中' })
        return
      }
      const text = String(msg.text || '').trim().slice(0, 2000)
      if (!text) return
      await startTextTurn(conn, { text, mode: 'call', turnId: msg.id, speak: true })
      return
    }
    if (msg.type === 'ptt_start') {
      if (conn.call) return
      conn.ptt = { active: true, chunks: [], bytes: 0 }
      send(conn, { type: 'ptt_started' })
      return
    }
    if (msg.type === 'ptt_end') {
      if (conn.call) return
      await handlePttEnd(conn)
      return
    }
    if (msg.type === 'call_start') {
      wsDebug('call_start conn=' + conn.id.slice(0, 8))
      if (conn.turn) abortTurn(conn, 'call-start')
      startCall(conn)
      return
    }
    if (msg.type === 'call_stop') {
      stopCall(conn)
      return
    }
    if (msg.type === 'interrupt') {
      if (conn.turn) abortTurn(conn, 'user')
      else send(conn, { type: 'interrupted', id: '', reason: 'user' })
      return
    }
    if (msg.type === 'get_status') {
      send(conn, { type: 'status', config: publicConfig(getConfig()), state: conn.state, call: conn.call })
      return
    }
  })

  ws.on('close', () => {
    clearTimeout(conn.authTimer)
    clearMergeTimer(conn)
    if (conn.turn) {
      conn.turn.aborted = true
      try { conn.turn.controller.abort() } catch {}
      conn.turn = null
    }
    conn.call = false
    conn.vad = null
    conns.delete(conn)
  })
  ws.on('error', () => {})
})

// 心跳：防止 NAT/代理把长连接掐掉
const heartbeat = setInterval(() => {
  for (const conn of conns) {
    conn.alive = false
    try { conn.ws.ping() } catch {}
    setTimeout(() => {
      if (!conn.alive && conn.ws.readyState === 1) { try { conn.ws.terminate() } catch {} }
    }, 12000).unref?.()
  }
}, 20000)
heartbeat.unref?.()

function shutdown(sig) {
  log(`收到 ${sig}，关闭服务`)
  try { clearInterval(heartbeat) } catch {}
  for (const conn of conns) { try { conn.ws.close(1001, 'server shutdown') } catch {} }
  try { wss.close() } catch {}
  try { server.close() } catch {}
  setTimeout(() => process.exit(0), 300).unref?.()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('unhandledRejection', (e) => log('unhandledRejection', readableError(e)))
process.on('uncaughtException', (e) => log('uncaughtException', String(e?.stack || e)))

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  const c = getConfig()
  const host = c.server.host || '127.0.0.1'
  const port = Number(c.server.port) || 8787
  server.listen(port, host, () => {
    log(`哥伦比娅语音服务已启动: http://${host}:${port}`)
    log(`配置: ${join(DATA_DIR, 'config.json')}  人设: ${join(DATA_DIR, 'persona.md')}`)
    log(`配对链接由 npm run pair 生成（二维码在 data/pairing.png）`)
  })
  server.on('error', (e) => { log('server error', String(e?.message || e)); process.exitCode = 1 })
}

export { server, store }
