// 会话合并/背景池策略测试：本地 mock 云端 + 真 server.mjs，不碰生产 data、不调真实 API。
// 覆盖：设置 API 校验与生效值、默认合并 2s、空闲重置等待（说话中不触发）、自定义等待、背景池不打断并在回复结束后补送。
import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DATA = join(ROOT, 'data-test-strategies')
const PORT = 18897
const MOCK_PORT = 18898
const TOKEN = 'test-token-strategies-123456'

if (existsSync(DATA)) rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
writeFileSync(join(DATA, 'persona.md'), '你是哥伦比娅。\n', 'utf8')
writeFileSync(join(DATA, 'config.json'), JSON.stringify({
  server: { host: '127.0.0.1', port: PORT, publicUrl: '' },
  access: { token: TOKEN },
  persona: { name: '哥伦比娅', systemPromptFile: 'persona.md', memoryRecall: false, personaState: false },
  llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'test-key', model: 'mock-llm', temperature: 0.6, maxTokens: 120, timeoutMs: 15000, historyMessages: 10, historyChars: 4000, stream: true },
  asr: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'test-key', model: 'mock-asr', language: 'zh', timeoutMs: 8000 },
  tts: { baseUrl: '', apiKey: '', model: '', voice: '', format: 'mp3', speed: 1, timeoutMs: 8000 },
  call: { sampleRate: 16000, vadThreshold: 0.02, silenceMs: 320, minSpeechMs: 80, maxUtteranceMs: 6000, bargeIn: true, bargeInThreshold: 0.04, bargeInMs: 120 },
  limits: { maxWsClients: 8, maxMessageBytes: 262144, maxHistoryStored: 100, authFailWindowMs: 60000, authFailMax: 5 },
}, null, 2), 'utf8')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mock = { asrQueue: [], llmRequests: [] }

const mockServer = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  if (req.headers.authorization !== 'Bearer test-key') { res.writeHead(401); res.end('{}'); return }
  if (u.pathname === '/v1/chat/completions') {
    const body = JSON.parse(raw.toString('utf8'))
    mock.llmRequests.push(body)
    const last = [...body.messages].reverse().find((m) => m.role === 'user')?.content || ''
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    if (String(last).includes('超慢任务')) await sleep(5000)
    else if (String(last).includes('慢任务')) await sleep(1600)
    const reply = String(last).includes('慢任务') ? '慢回答。' : '收到。'
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: reply } }] }) + '\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }
  if (u.pathname === '/v1/audio/transcriptions') {
    const text = mock.asrQueue.shift() || ''
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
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
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / sr) * amp * 32767), i * 2)
  return b
}

class WsClient {
  constructor(url, token) {
    this.url = url; this.token = token; this.events = []; this.waiters = []; this.ws = null
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url)
      this.ws = ws
      const t = setTimeout(() => reject(new Error('ws timeout')), 5000)
      ws.on('open', () => { clearTimeout(t); resolve() })
      ws.on('error', (e) => { clearTimeout(t); reject(e) })
      ws.on('message', (data) => {
        let m; try { m = JSON.parse(data.toString()) } catch { return }
        m._at = Date.now()
        this.events.push(m)
        for (const w of [...this.waiters]) {
          if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(m) }
        }
      })
    })
  }
  send(obj) { this.ws.send(JSON.stringify(obj)) }
  bin(buf) { this.ws.send(buf) }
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

const checks = []
function ok(name, cond, extra = '') {
  checks.push({ name, pass: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`)
}

let serverChild = null
async function waitHealth(timeout = 8000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) return true } catch {}
    await sleep(150)
  }
  return false
}
async function api(method, path, body, token = TOKEN) {
  const headers = { authorization: 'Bearer ' + token }
  let payload
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers, body: payload })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, json: j }
}
async function setSettings(obj) { const r = await api('POST', '/api/settings', obj); if (r.status !== 200) throw new Error('settings set failed ' + JSON.stringify(r.json)); return r.json }
function speak(c, text, silenceFrames = 28) {
  mock.asrQueue.push(text)
  c.bin(makePcm(320))
  for (let i = 0; i < silenceFrames; i++) c.bin(Buffer.alloc(640))
}

async function main() {
  await listen(mockServer, MOCK_PORT)
  serverChild = spawn(process.execPath, [join(ROOT, 'server.mjs')], { cwd: ROOT, env: { ...process.env, COLUMBINA_VOICE_DATA: DATA }, stdio: ['ignore', 'pipe', 'pipe'] })
  const log = []
  serverChild.stdout.on('data', (d) => log.push(String(d)))
  serverChild.stderr.on('data', (d) => log.push(String(d)))
  const healthy = await waitHealth()
  ok('server starts', healthy, log.join('').slice(-500))
  if (!healthy) throw new Error(log.join('').slice(-800))

  // 1) 设置 API：未授权/校验/默认生效值
  const unauth = await api('GET', '/api/settings', undefined, 'bad-token')
  ok('settings requires auth', unauth.status === 401)
  const initial = await api('GET', '/api/settings')
  ok('settings GET shape', initial.status === 200 && initial.json.settings.mergeWindow.enabled === false
    && initial.json.effective.merge.waitMs === 2000 && initial.json.effective.merge.maxWaitMs === 8000 && initial.json.effective.merge.maxCount === 6
    && initial.json.effective.pool.enabled === false && initial.json.effective.pool.maxItems === 40 && initial.json.effective.pool.injectLimit === 20,
    JSON.stringify(initial.json?.effective))
  const bad1 = await api('POST', '/api/settings', { mergeWindow: { waitSec: 61 } })
  const bad2 = await api('POST', '/api/settings', { mergeWindow: { maxCount: 1.5 } })
  const bad3 = await api('POST', '/api/settings', { backgroundPool: { enabled: 'yes' } })
  ok('settings rejects invalid values', bad1.status === 400 && bad2.status === 400 && bad3.status === 400,
    [bad1.status, bad2.status, bad3.status].join(','))
  const unchanged = await api('GET', '/api/settings')
  ok('invalid POST does not change settings', unchanged.json.settings.mergeWindow.waitSec === 15 && unchanged.json.settings.backgroundPool.enabled === false)

  const c = new WsClient(`ws://127.0.0.1:${PORT}/ws`, TOKEN)
  await c.connect()
  c.send({ type: 'hello', token: TOKEN, clientId: 'strategies-test', mode: 'info' })
  await c.waitFor((m) => m.type === 'hello_ok', 4000, 'hello_ok')
  c.send({ type: 'call_start' })
  await c.waitFor((m) => m.type === 'call_started', 3000, 'call_started')

  // 2) 自定义合并窗口：1s 静默；期间再次说话要等第二句说完再重新计时，不能提前送
  const set1 = await setSettings({ mergeWindow: { enabled: true, waitSec: 1, maxWaitSec: 4, maxCount: 10 }, backgroundPool: { enabled: false } })
  ok('settings custom effective', set1.effective.merge.source === 'custom' && set1.effective.merge.waitMs === 1000
    && set1.effective.merge.maxWaitMs === 4000 && set1.effective.merge.maxCount === 10 && set1.effective.pool.enabled === false)
  c.clear(); mock.llmRequests.length = 0
  speak(c, '第一句')
  const asr1 = await c.waitFor((m) => m.type === 'asr_final' && m.text === '第一句', 5000, 'asr 第一句')
  await sleep(220) // A 的 1s 空闲窗还没到；这时继续说第二句
  speak(c, '第二句')
  const asr2 = await c.waitFor((m) => m.type === 'asr_final' && m.text === '第二句', 5000, 'asr 第二句')
  const beforeSecondDone = c.events.some((m) => m.type === 'user_message')
  ok('idle window waits for follow-up speech (no premature submit)', !beforeSecondDone, 'user_message before second utterance finished')
  const um = await c.waitFor((m) => m.type === 'user_message', 5000, 'merged user_message')
  const waitedAfterSecondAsr = um._at - asr2._at
  ok('merged text combines both utterances', um.text === '第一句\n第二句', JSON.stringify(um.text))
  ok('idle timer restarts from the last utterance (about 1s after ASR result)', waitedAfterSecondAsr >= 650 && waitedAfterSecondAsr <= 2500, 'waited=' + waitedAfterSecondAsr + 'ms')
  await c.waitFor((m) => m.type === 'reply_end', 5000, 'merged reply_end')
  ok('merged batch produces a single LLM request', mock.llmRequests.length === 1 && String(mock.llmRequests[0].messages.slice(-1)[0].content).includes('第一句\n第二句'),
    'llmRequests=' + mock.llmRequests.length + ' last=' + JSON.stringify(mock.llmRequests[0]?.messages?.slice(-1)[0]?.content).slice(0, 120))

  // 3) waitSec=0 → 立即送出；再测最大条数触发
  await setSettings({ mergeWindow: { enabled: true, waitSec: 0, maxWaitSec: 4, maxCount: 2 }, backgroundPool: { enabled: false } })
  c.clear(); mock.llmRequests.length = 0
  speak(c, '零等待')
  const um0 = await c.waitFor((m) => m.type === 'user_message' && m.text === '零等待', 2500, 'zero wait user_message')
  ok('waitSec=0 submits without idle delay', !!um0)
  await c.waitFor((m) => m.type === 'reply_end', 5000, 'zero wait reply_end')
  // count trigger: maxCount=2, wait 10s, 两句分开说，第二句 ASR 返回后立即合并送
  await setSettings({ mergeWindow: { enabled: true, waitSec: 10, maxWaitSec: 30, maxCount: 2 }, backgroundPool: { enabled: false } })
  c.clear(); mock.llmRequests.length = 0
  speak(c, '计数一')
  await c.waitFor((m) => m.type === 'asr_final' && m.text === '计数一', 5000, 'count asr1')
  speak(c, '计数二')
  const asrC2 = await c.waitFor((m) => m.type === 'asr_final' && m.text === '计数二', 5000, 'count asr2')
  const umC = await c.waitFor((m) => m.type === 'user_message', 1500, 'count user_message')
  ok('maxCount triggers an immediate merged submit', umC.text === '计数一\n计数二' && (umC._at - asrC2._at) < 800, 'text=' + JSON.stringify(umC.text) + ' delay=' + (umC._at - asrC2._at))
  await c.waitFor((m) => m.type === 'reply_end', 5000, 'count reply_end')

  // 3b) maxWaitSec：空闲等待设得比最长等待长时，到最长等待也送
  await setSettings({ mergeWindow: { enabled: true, waitSec: 10, maxWaitSec: 1, maxCount: 10 }, backgroundPool: { enabled: false } })
  c.clear(); mock.llmRequests.length = 0
  speak(c, '最长等待测试')
  const asrMax = await c.waitFor((m) => m.type === 'asr_final' && m.text === '最长等待测试', 5000, 'maxwait asr')
  const umMax = await c.waitFor((m) => m.type === 'user_message', 2500, 'maxwait user_message')
  ok('maxWaitSec caps the idle wait', umMax.text === '最长等待测试' && (umMax._at - asrMax._at) < 2500, 'delay=' + (umMax._at - asrMax._at))
  await c.waitFor((m) => m.type === 'reply_end', 5000, 'maxwait reply_end')

  // 4) 背景池：回复慢时新语音不打断，当前轮结束后按注入上限补送
  const set2 = await setSettings({ mergeWindow: { enabled: true, waitSec: 0, maxWaitSec: 8, maxCount: 10 }, backgroundPool: { enabled: true, maxItems: 3, injectLimit: 2 } })
  ok('pool settings effective', set2.effective.pool.enabled === true && set2.effective.pool.maxItems === 3 && set2.effective.pool.injectLimit === 2)
  c.clear(); mock.llmRequests.length = 0
  speak(c, '慢任务')
  const umSlow = await c.waitFor((m) => m.type === 'user_message' && m.text === '慢任务', 3000, 'slow user_message')
  ok('slow turn starts immediately with waitSec=0', !!umSlow)
  speak(c, '补一句')
  const asrFollow = await c.waitFor((m) => m.type === 'asr_final' && m.text === '补一句', 4000, 'follow asr')
  ok('speech while busy is transcribed in pool mode', !!asrFollow)
  await sleep(250)
  const interrupted = c.events.some((m) => m.type === 'interrupted')
  const premature = c.events.some((m) => m.type === 'user_message' && String(m.text).includes('补一句'))
  ok('pool mode does not barge-in or start a parallel turn', !interrupted && !premature, 'interrupted=' + interrupted + ' premature=' + premature)
  const end1 = await c.waitFor((m) => m.type === 'reply_end', 6000, 'slow reply_end')
  const umFollow = await c.waitFor((m) => m.type === 'user_message' && String(m.text).includes('补一句'), 4000, 'pooled follow-up user_message')
  ok('pooled message is delivered after current turn', umFollow._at >= end1._at && umFollow.text === '补一句', 'end1=' + end1._at + ' follow=' + umFollow._at + ' text=' + JSON.stringify(umFollow.text))
  const end2 = await c.waitFor((m) => m.type === 'reply_end' && m.id !== end1.id, 5000, 'pooled reply_end')
  ok('pooled turn gets its own reply', !!end2 && mock.llmRequests.length === 2, 'llmRequests=' + mock.llmRequests.length)

  // 4b) 背景池上限（丢最旧）与注入上限段数（每轮最多补送 N 段）
  await setSettings({ mergeWindow: { enabled: true, waitSec: 0, maxWaitSec: 8, maxCount: 10 }, backgroundPool: { enabled: true, maxItems: 2, injectLimit: 1 } })
  c.clear(); mock.llmRequests.length = 0
  speak(c, '超慢任务')
  await c.waitFor((m) => m.type === 'user_message' && m.text === '超慢任务', 3000, 'cap slow start')
  for (const t of ['甲', '乙', '丙']) {
    speak(c, t)
    await c.waitFor((m) => m.type === 'asr_final' && m.text === t, 4000, 'cap asr ' + t)
    await sleep(120)
  }
  await sleep(250)
  ok('pool cap drops the oldest over-limit message', !c.events.some((m) => m.type === 'user_message' && m.text === '甲'))
  ok('full pool still does not barge in', !c.events.some((m) => m.type === 'interrupted'))
  const slowEnd = await c.waitFor((m) => m.type === 'reply_end' && String(m.id).length > 0, 9000, '超慢 reply_end')
  const p1 = await c.waitFor((m) => m.type === 'user_message' && m.text === '乙', 3000, 'inject 乙 only')
  ok('injectLimit sends only the first pooled segment per turn', p1.text === '乙', JSON.stringify(p1.text))
  const p1End = await c.waitFor((m) => m.type === 'reply_end' && m.id !== slowEnd.id, 5000, 'inject 乙 reply')
  const p2 = await c.waitFor((m) => m.type === 'user_message' && m.text === '丙', 3000, 'inject 丙')
  ok('remaining pooled message is delivered on the next turn', p2.text === '丙' && p2._at >= p1End._at, JSON.stringify(p2.text))
  await c.waitFor((m) => m.type === 'reply_end' && m.id !== p1End.id, 5000, 'inject 丙 reply')

  // 4c) 通话中手动输入文字：call_chat 也走同一条通话连接回复
  c.clear(); mock.llmRequests.length = 0
  c.send({ type: 'call_chat', text: '打字测试', id: 'typed-1' })
  const umTyped = await c.waitFor((m) => m.type === 'user_message' && m.text === '打字测试', 4000, 'typed user_message')
  const endTyped = await c.waitFor((m) => m.type === 'reply_end' && m.id === 'typed-1', 5000, 'typed reply_end')
  ok('call_chat accepts manual text while in call', !!umTyped && !!endTyped && mock.llmRequests.length === 1
    && String(mock.llmRequests[0].messages.slice(-1)[0].content).includes('打字测试'))

  // 5) 恢复默认（总开关关）→ 生效回 2/8/6 + barge-in
  const setDefaultOff = await setSettings({ mergeWindow: { enabled: false }, backgroundPool: { enabled: false } })
  ok('master switches off fall back to defaults', setDefaultOff.effective.merge.source === 'default' && setDefaultOff.effective.merge.waitMs === 2000
    && setDefaultOff.effective.merge.maxWaitMs === 8000 && setDefaultOff.effective.merge.maxCount === 6
    && setDefaultOff.effective.pool.enabled === false && setDefaultOff.effective.pool.maxItems === 40 && setDefaultOff.effective.pool.injectLimit === 20
    && setDefaultOff.settings.mergeWindow.enabled === false && setDefaultOff.settings.backgroundPool.enabled === false)

  c.send({ type: 'call_stop' })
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
