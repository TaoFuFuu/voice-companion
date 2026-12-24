// 真实浏览器（Edge headless）UI 冒烟：假麦克风 + mock 云端，验证信息模式发字、通话模式说话、音频与字幕渲染。
import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DATA = join(ROOT, 'data-ui')
const PORT = 18797
const MOCK_PORT = 18798
const TOKEN = 'ui-test-token-abcdef'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

if (existsSync(DATA)) rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
writeFileSync(join(DATA, 'persona.md'), '你是哥伦比娅，桃FuFuu 的伙伴。你不是 Fairy。\n', 'utf8')
writeFileSync(join(DATA, 'config.json'), JSON.stringify({
  server: { host: '127.0.0.1', port: PORT, publicUrl: '' },
  access: { token: TOKEN },
  persona: { name: '哥伦比娅', systemPromptFile: 'persona.md', memoryRecall: false, personaState: false },
  llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'ui-key', model: 'mock-llm', temperature: 0.6, maxTokens: 120, timeoutMs: 15000, historyMessages: 10, historyChars: 4000, stream: true },
  asr: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'ui-key', model: 'mock-asr', language: 'zh', timeoutMs: 8000 },
  tts: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'ui-key', model: 'mock-tts', voice: 'mock-voice', format: 'wav', speed: 1.0, timeoutMs: 8000 },
  call: { sampleRate: 16000, vadThreshold: 0.02, silenceMs: 320, minSpeechMs: 80, maxUtteranceMs: 3000, bargeIn: true, bargeInThreshold: 0.04, bargeInMs: 140 },
  limits: { maxWsClients: 8, maxMessageBytes: 262144, maxHistoryStored: 100, authFailWindowMs: 60000, authFailMax: 5 },
}, null, 2), 'utf8')

// 给假麦克风用的 WAV：0.5s 440Hz + 1s 静音，循环
{
  const sr = 16000, pattern = [];
  for (let r = 0; r < 6; r++) {
    for (let i = 0; i < sr * 0.5; i++) pattern.push(Math.sin(2 * Math.PI * 440 * i / sr) * 0.35)
    for (let i = 0; i < sr * 1.0; i++) pattern.push(0)
  }
  const b = Buffer.alloc(44 + pattern.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + pattern.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24)
  b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(pattern.length * 2, 40)
  pattern.forEach((v, i) => b.writeInt16LE(Math.round(v * 32767), 44 + i * 2))
  writeFileSync(join(ROOT, 'tests', 'speech.wav'), b)
}

function wavSilence(ms = 60, sr = 16000) {
  const n = Math.round(sr * ms / 1000)
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24)
  b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  return b
}

const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  if (u.pathname === '/v1/chat/completions') {
    const body = JSON.parse(raw.toString('utf8'))
    const last = [...body.messages].reverse().find((m) => m.role === 'user')?.content || ''
    const reply = last.includes('喂，哥伦比娅') ? '我在。怎么啦？' : '你好呀。今天过得怎么样？'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const p of (reply.match(/[^。！？]+[。！？]?/g) || [reply])) {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: p } }] }) + '\n\n')
      await new Promise((r) => setTimeout(r, 20))
    }
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }
  if (u.pathname === '/v1/audio/transcriptions') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: '喂，哥伦比娅' }))
    return
  }
  if (u.pathname === '/v1/audio/speech') {
    const wav = wavSilence(60)
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length })
    res.end(wav)
    return
  }
  res.writeHead(404); res.end('{}')
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
  cwd: ROOT,
  env: { ...process.env, COLUMBINA_VOICE_DATA: DATA },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
child.stdout.on('data', (d) => { log += d })
child.stderr.on('data', (d) => { log += d })
let healthy = false
for (let i = 0; i < 50; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) { healthy = true; break } } catch {}
  await new Promise((r) => setTimeout(r, 150))
}
if (!healthy) { console.error('server failed', log); process.exit(1) }

const checks = []
const ok = (name, cond, extra = '') => { checks.push({ name, pass: !!cond }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`) }

let browser
try {
  browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-gpu', '--mute-audio',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=' + join(ROOT, 'tests', 'speech.wav'),
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=390,844',
    ],
    defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  })
  const page = await browser.newPage()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push('console: ' + msg.text()) })
  await browser.defaultBrowserContext().overridePermissions(`http://127.0.0.1:${PORT}`, ['microphone'])
  await page.goto(`http://127.0.0.1:${PORT}/?t=${TOKEN}`, { waitUntil: 'networkidle2' })
  await page.waitForFunction(() => document.querySelector('#connText')?.textContent === '已连接', { timeout: 6000 }).catch(() => {})
  ok('page title/brand', (await page.title()).includes('哥伦比娅') && (await page.$eval('.brand-name', (e) => e.textContent)) === '哥伦比娅')
  ok('connected badge', (await page.$eval('#connText', (e) => e.textContent)) === '已连接')
  ok('config status ready', (await page.$eval('#cfgStatus', (e) => e.textContent)).includes('已就绪'))
  ok('no FAIL/error in initial UI', pageErrors.length === 0, pageErrors.join(' | '))

  // info chat
  await page.type('#textInput', '你好')
  await page.click('#sendBtn')
  await page.waitForFunction(() => [...document.querySelectorAll('.msg.assistant .bubble')].some((e) => e.textContent.includes('你好呀。今天过得怎么样？')), { timeout: 8000 })
  const msgCount = await page.$$eval('.msg', (els) => els.length)
  ok('info chat: user + assistant bubbles', msgCount === 2, `count=${msgCount}`)
  const replayVisible = await page.$eval('.msg.assistant .replay-btn', (e) => !e.hidden)
  ok('info chat: audio segments arrived, replay shown', replayVisible)
  await page.screenshot({ path: join(ROOT, 'logs', 'ui-info.png') })

  // call mode
  await page.click('#modeCallBtn')
  await page.click('#startCallBtn')
  await page.waitForFunction(() => document.querySelector('#callTimer') && !document.querySelector('#callTimer').hidden, { timeout: 6000 })
  // 等麦克风假音频触发一轮：文字消息里出现“喂，哥伦比娅”和回复
  await page.waitForFunction(() => [...document.querySelectorAll('.msg.user .bubble')].some((e) => e.textContent.includes('喂，哥伦比娅')), { timeout: 15000 })
  await page.waitForFunction(() => [...document.querySelectorAll('.msg.assistant .bubble')].some((e) => e.textContent.includes('我在。怎么啦？')), { timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('#callSubtitle')?.textContent.includes('我在'), { timeout: 12000 }).catch(() => {})
  const callOk = await page.evaluate(() => ({
    state: document.querySelector('#callState')?.textContent || '',
    sub: document.querySelector('#callSubtitle')?.textContent || '',
    endDisabled: document.querySelector('#endCallBtn')?.disabled,
    timer: document.querySelector('#callTimer')?.textContent || '',
  }))
  ok('call mode: fake mic -> ASR -> LLM -> UI', callOk.sub.includes('我在') || callOk.state.length > 0, JSON.stringify(callOk))
  ok('call buttons enabled', callOk.endDisabled === false)
  await page.screenshot({ path: join(ROOT, 'logs', 'ui-call.png') })
  // hangup
  await page.click('#endCallBtn')
  await page.waitForFunction(() => document.querySelector('#startCallBtn') && !document.querySelector('#startCallBtn').disabled, { timeout: 5000 }).catch(() => {})
  ok('hangup restores UI', await page.$eval('#startCallBtn', (e) => e.textContent === '开始通话'))
  ok('no JS errors during flows', pageErrors.length === 0, pageErrors.join(' | '))
} catch (e) {
  console.error('UI TEST ERROR:', e?.stack || e)
  console.error('server log tail:', log.slice(-800))
  process.exitCode = 1
} finally {
  try { await browser?.close() } catch {}
  try { child.kill('SIGTERM') } catch {}
  try { mock.close() } catch {}
  try { rmSync(DATA, { recursive: true, force: true }) } catch {}
}
const failed = checks.filter((c) => !c.pass)
console.log(`\n${checks.length - failed.length}/${checks.length} UI checks passed`)
if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join('; ')); process.exitCode = 1 }
await new Promise((r) => setTimeout(r, 200))
process.exit(process.exitCode || 0)
