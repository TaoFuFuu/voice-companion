// 端到端自测：本地 mock 云端 LLM/ASR/TTS + 真 server.mjs + WebSocket 客户端。
// 不触真实云端、不碰 F:\dsh\voice\data（用 data-test 临时目录）。
import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DATA = join(ROOT, 'data-test')
const PORT = 18787
const MOCK_PORT = 18788
const TOKEN = 'test-token-1234567890'

if (existsSync(DATA)) rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
writeFileSync(join(DATA, 'persona.md'), '你是哥伦比娅，不是 Fairy。\n', 'utf8')
writeFileSync(join(DATA, 'config.json'), JSON.stringify({
  server: { host: '127.0.0.1', port: PORT, publicUrl: '' },
  access: { token: TOKEN },
  persona: { name: '哥伦比娅', systemPromptFile: 'persona.md', memoryRecall: false, personaState: false },
  llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'test-key', model: 'mock-llm', temperature: 0.6, maxTokens: 120, timeoutMs: 15000, historyMessages: 10, historyChars: 4000, stream: true },
  asr: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'test-key', model: 'mock-asr', language: 'zh', timeoutMs: 8000 },
  tts: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'test-key', model: 'mock-tts', voice: 'mock-voice', format: 'wav', speed: 1.0, timeoutMs: 8000 },
  call: { sampleRate: 16000, vadThreshold: 0.02, silenceMs: 320, minSpeechMs: 80, maxUtteranceMs: 6000, bargeIn: true, bargeInThreshold: 0.04, bargeInMs: 120 },
  limits: { maxWsClients: 8, maxMessageBytes: 262144, maxHistoryStored: 100, authFailWindowMs: 60000, authFailMax: 5 },
}, null, 2), 'utf8')

const mock = {
  asrQueue: [],
  ttsRequests: [],
  llmRequests: [],
  transcripts: 0,
  slowNext: false,
  asrDelayMs: 0,
}

function wavSilence(ms = 80, sr = 16000) {
  const n = Math.round(sr * ms / 1000)
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24)
  b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  return b
}

const mockServer = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  const auth = req.headers.authorization || ''
  const deny = () => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'bad key' } })) }
  if (auth !== 'Bearer test-key') return deny()

  if (u.pathname === '/v1/chat/completions') {
    const body = JSON.parse(raw.toString('utf8'))
    mock.llmRequests.push(body)
    const last = [...body.messages].reverse().find((m) => m.role === 'user')?.content || ''
    const slow = last.includes('打断测试') || last.includes('慢慢说')
    let reply = '你好呀。今天过得怎么样？'
    if (last.includes('报时')) reply = '现在是晚上十一点半。你还不睡吗？'
    if (last.includes('打断测试')) reply = '我正在说一件很长很长的事情，还没说完呢，你等一下，我慢慢告诉你。这是第二句话。然后还有第三句话。'
    if (last.includes('新的问题')) reply = '听到了。你说吧。'
    if (last.includes('喂，哥伦比娅')) reply = '我在。怎么啦？'
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const parts = reply.match(/[^。！？]+[。！？]?/g) || [reply]
    for (const p of parts) {
      const payload = JSON.stringify({ choices: [{ delta: { content: p } }] })
      res.write('data: ' + payload + '\n\n')
      await new Promise((r) => setTimeout(r, slow ? 900 : 25))
    }
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  if (u.pathname === '/v1/audio/transcriptions') {
    mock.transcripts++
    if (mock.asrDelayMs > 0) await sleep(mock.asrDelayMs)
    const text = String(raw.toString('utf8')).includes('speech.wav') || raw.length > 500
    let out = ''
    if (mock.asrQueue.length) out = mock.asrQueue.shift()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: out }))
    return
  }

  if (u.pathname === '/v1/audio/speech') {
    const body = JSON.parse(raw.toString('utf8'))
    mock.ttsRequests.push(body)
    const wav = wavSilence(60)
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length })
    res.end(wav)
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
}

function makePcm(ms, freq = 440, amp = 0.35, sr = 16000) {
  const n = Math.round(sr * ms / 1000)
  const b = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * freq * i / sr) * amp * 32767)
    b.writeInt16LE(v, i * 2)
  }
  return b
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function ok(name, cond, extra = '') {
  checks.push({ name, pass: !!cond, extra })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`)
}

class WsClient {
  constructor(url, token) {
    this.url = url; this.token = token; this.events = []; this.waiters = []; this.closed = null
    this.ws = null
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url)
      this.ws = ws
      const t = setTimeout(() => reject(new Error('ws connect timeout')), 5000)
      ws.on('open', () => { clearTimeout(t); resolve() })
      ws.on('error', (e) => { clearTimeout(t); reject(e) })
      ws.on('message', (data) => {
        let m
        try { m = JSON.parse(data.toString()) } catch { return }
        this.events.push(m)
        for (const w of [...this.waiters]) {
          if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(m) }
        }
      })
      ws.on('close', (code) => { this.closed = code })
    })
  }
  send(obj) { this.ws.send(JSON.stringify(obj)) }
  bin(buf) { this.ws.send(buf) }
  hello(token = this.token) { this.send({ type: 'hello', token, clientId: 'test', mode: 'info' }) }
  waitFor(pred, timeout = 8000, label = 'event') {
    const existing = this.events.find(pred)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const w = { pred, resolve, timer: null }
      w.timer = setTimeout(() => {
        const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1)
        reject(new Error('timeout waiting ' + label + '; events=' + this.events.map((e) => e.type).join(',')))
      }, timeout)
      this.waiters.push(w)
    })
  }
  clear() { this.events = [] }
  close() { try { this.ws.close() } catch {} }
}

let serverChild = null
async function waitHealth(timeout = 8000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`)
      if (r.ok) return true
    } catch {}
    await sleep(150)
  }
  return false
}

async function main() {
  await listen(mockServer, MOCK_PORT)
  const log = []
  serverChild = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, COLUMBINA_VOICE_DATA: DATA },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serverChild.stdout.on('data', (d) => log.push(String(d)))
  serverChild.stderr.on('data', (d) => log.push(String(d)))
  const healthy = await waitHealth()
  ok('server starts', healthy, log.join('').slice(-500))
  if (!healthy) throw new Error('server failed to start: ' + log.join('').slice(-800))

  // HTTP
  const health = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.json())
  ok('health endpoint', health.ok === true)
  const unauth = await fetch(`http://127.0.0.1:${PORT}/api/status`)
  ok('status requires token', unauth.status === 401)
  const status = await fetch(`http://127.0.0.1:${PORT}/api/status?token=${TOKEN}`).then((r) => r.json())
  ok('status has no secrets', status.ok && !JSON.stringify(status).includes('test-key') && status.config.llm.configured)
  const html = await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.text())
  ok('index page served', html.includes('哥伦比娅') && !/fairy/i.test(html))
  const traversal = await fetch(`http://127.0.0.1:${PORT}/..%2fconfig.json`)
  ok('path traversal rejected', traversal.status === 404)

  // WS auth
  const bad = new WsClient(`ws://127.0.0.1:${PORT}/ws`, 'wrong')
  await bad.connect()
  bad.hello('wrong-token')
  const authErr = await bad.waitFor((m) => m.type === 'auth_error', 3000, 'auth_error')
  await sleep(150)
  ok('bad token rejected', !!authErr && bad.closed === 4401, `closed=${bad.closed}`)
  bad.close()

  const c = new WsClient(`ws://127.0.0.1:${PORT}/ws`, TOKEN)
  await c.connect()
  c.hello()
  const hello = await c.waitFor((m) => m.type === 'hello_ok', 4000, 'hello_ok')
  ok('good token accepted, persona name', hello.name === '哥伦比娅' && hello.config.llm.configured)
  ok('no keys leaked in hello_ok', !JSON.stringify(hello).includes('test-key'))

  // 1) info chat, streaming + 逐句 tts
  c.clear()
  c.send({ type: 'chat', id: 't-info-1', text: '你好', speak: true })
  const endInfo = await c.waitFor((m) => m.type === 'reply_end', 8000, 'reply_end')
  await c.waitFor((m) => m.type === 'state' && m.state === 'idle', 2000, 'info state idle')
  const infoDeltas = c.events.filter((m) => m.type === 'assistant_delta').map((m) => m.delta).join('')
  const infoAudio = c.events.filter((m) => m.type === 'audio')
  ok('info: streaming reply complete', infoDeltas === '你好呀。今天过得怎么样？' && endInfo.audioCount >= 2, `deltas=${infoDeltas} audio=${infoAudio.length}`)
  ok('info: audio returned & sentence split', infoAudio.length >= 2 && infoAudio.every((a) => a.data && a.mime === 'audio/wav') && infoAudio.some((a) => a.text.includes('你好呀')))
  ok('info: tts got cloned voice config', mock.ttsRequests.length >= 2 && mock.ttsRequests[0].voice === 'mock-voice' && mock.ttsRequests[0].model === 'mock-tts')
  const sys0 = mock.llmRequests[0].messages[0].content
  ok('info: context included persona not fairy', /哥伦比娅/.test(sys0) && !/你是\s*Fairy/.test(sys0) && !/你是费莉/.test(sys0))
  ok('info: state returns idle', c.events.filter((m) => m.type === 'state').slice(-1)[0]?.state === 'idle')
  const hist = await fetch(`http://127.0.0.1:${PORT}/api/history?token=${TOKEN}`).then((r) => r.json())
  ok('history persisted', hist.messages.length === 2 && hist.messages[0].role === 'user' && hist.messages[1].role === 'assistant')

  // 1b) 普通文字聊天：speak:false 只回文字，不触发 TTS / audio
  const ttsBeforeText = mock.ttsRequests.length
  c.clear()
  c.send({ type: 'chat', id: 't-info-text', text: '纯文字聊天', speak: false })
  const endTextOnly = await c.waitFor((m) => m.type === 'reply_end', 6000, 'text-only reply_end')
  const textDeltas = c.events.filter((m) => m.type === 'assistant_delta').map((m) => m.delta).join('')
  ok('info text chat skips TTS when speak=false', textDeltas === '你好呀。今天过得怎么样？' && endTextOnly.audioCount === 0
    && mock.ttsRequests.length === ttsBeforeText && !c.events.some((m) => m.type === 'audio'),
    `deltas=${textDeltas} audioCount=${endTextOnly.audioCount} tts=${mock.ttsRequests.length - ttsBeforeText}`)
  await c.waitFor((m) => m.type === 'state' && m.state === 'idle', 2000, 'text-only state idle')

  // 2) PTT -> text (does not call LLM automatically)
  mock.asrQueue.push('按着说的字')
  const llmBefore = mock.llmRequests.length
  c.clear()
  c.send({ type: 'ptt_start' })
  await c.waitFor((m) => m.type === 'ptt_started', 2000, 'ptt_started')
  c.bin(makePcm(300))
  c.send({ type: 'ptt_end' })
  const ptt = await c.waitFor((m) => m.type === 'ptt_text', 5000, 'ptt_text')
  ok('ptt transcript returned, no auto send', ptt.text === '按着说的字' && mock.llmRequests.length === llmBefore)

  // 3) call mode: voice in -> ASR -> LLM -> TTS
  mock.asrQueue.push('喂，哥伦比娅')
  c.clear()
  c.send({ type: 'call_start' })
  await c.waitFor((m) => m.type === 'call_started', 3000, 'call_started')
  c.bin(makePcm(360))
  for (let i = 0; i < 35; i++) c.bin(Buffer.alloc(640)) // 700ms 静音
  const callAsr = await c.waitFor((m) => m.type === 'asr_final' && m.text, 5000, 'call asr')
  const callEnd = await c.waitFor((m) => m.type === 'reply_end', 8000, 'call reply_end')
  await sleep(80)
  await c.waitFor((m) => m.type === 'state' && m.state === 'listening', 2000, 'call state listening')
  const callAudio = c.events.filter((m) => m.type === 'audio')
  ok('call: ASR text', callAsr.text === '喂，哥伦比娅')
  ok('call: LLM reply + audio', callAudio.length >= 2 && callEnd.audioCount >= 2 && c.events.some((m) => m.type === 'assistant_done' && /我在/.test(m.text)))
  ok('call: returns listening', c.events.filter((m) => m.type === 'state').slice(-1)[0]?.state === 'listening')

  // 4) barge-in during slow generation
  mock.asrQueue.push('打断测试', '新的问题')
  c.clear()
  c.bin(makePcm(320))
  for (let i = 0; i < 30; i++) c.bin(Buffer.alloc(640))
  const slowAsr = await c.waitFor((m) => m.type === 'asr_final' && m.text === '打断测试', 5000, 'slow asr')
  ok('barge-in: slow turn started', !!slowAsr)
  await c.waitFor((m) => m.type === 'assistant_delta', 5000, 'slow delta')
  await sleep(80)
  c.bin(makePcm(320))
  for (let i = 0; i < 35; i++) c.bin(Buffer.alloc(640))
  const interrupted = await c.waitFor((m) => m.type === 'interrupted' && m.reason === 'barge-in', 5000, 'interrupted')
  ok('barge-in: interrupted fired', !!interrupted)
  const secondAsr = await c.waitFor((m) => m.type === 'asr_final' && m.text === '新的问题', 6000, 'second asr')
  const secondEnd = await c.waitFor((m) => m.type === 'user_message' && m.text === '新的问题', 4000, 'second user msg')
  ok('barge-in: next utterance transcribed', secondAsr.text === '新的问题' && !!secondEnd)
  // 等新一轮完成
  await c.waitFor((m) => m.type === 'reply_end' && m.id === secondAsr.id, 8000, 'second reply_end')

  // 4b) ASR 请求还没返回时又说了一句：第二段不能丢
  mock.asrDelayMs = 900
  mock.asrQueue.push('第一段', '第二段')
  c.clear()
  c.bin(makePcm(320)); for (let i = 0; i < 20; i++) c.bin(Buffer.alloc(640))
  c.bin(makePcm(320)); for (let i = 0; i < 20; i++) c.bin(Buffer.alloc(640))
  const asr1 = await c.waitFor((m) => m.type === 'asr_final' && m.text === '第一段', 6000, 'queued asr 1')
  const asr2 = await c.waitFor((m) => m.type === 'asr_final' && m.text === '第二段', 8000, 'queued asr 2')
  ok('ASR busy: second utterance queued and processed', asr1.text === '第一段' && asr2.text === '第二段')
  await c.waitFor((m) => m.type === 'reply_end' && m.id === asr2.id, 8000, 'queued second reply_end')
  mock.asrDelayMs = 0

  // 5) call_stop
  c.clear()
  c.send({ type: 'call_stop' })
  await c.waitFor((m) => m.type === 'call_stopped', 3000, 'call_stopped')
  await c.waitFor((m) => m.type === 'state' && m.state === 'idle', 2000, 'call state idle')
  ok('call stopped -> idle', c.events.filter((m) => m.type === 'state').slice(-1)[0]?.state === 'idle')

  // 6) reset
  const reset = await fetch(`http://127.0.0.1:${PORT}/api/reset?token=${TOKEN}`, { method: 'POST' }).then((r) => r.json())
  const hist2 = await fetch(`http://127.0.0.1:${PORT}/api/history?token=${TOKEN}`).then((r) => r.json())
  ok('reset clears history', reset.ok && hist2.messages.length === 0)

  c.close()
  const failed = checks.filter((x) => !x.pass)
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join('; ')); process.exitCode = 1 }
}

try {
  await main()
} catch (e) {
  console.error('TEST ERROR:', e?.stack || e)
  process.exitCode = 1
} finally {
  try { serverChild?.kill('SIGTERM') } catch {}
  await sleep(250)
  try { mockServer.close() } catch {}
  await sleep(100)
  try { rmSync(DATA, { recursive: true, force: true }) } catch {}
  process.exit(process.exitCode || 0)
}
